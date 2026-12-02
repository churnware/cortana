import type { Engine } from "../core/engine.ts";
import { renderPrompt } from "../core/prompt.ts";
import { newId } from "../core/toolparse.ts";
import { fromBase64 } from "../core/attachments.ts";
import { effortFromBudget, normalizeEffort, type Effort } from "../core/models.ts";
import { CopilotBusyError, type Attachment, type ChatRequest, type Message, type ToolChoice } from "../core/types.ts";
import { estimateTokens, json, sseStream } from "./sse.ts";

type Block =
  | { type: "text"; text: string }
  | { type: "image"; source?: unknown }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
  | { type: "tool_result"; tool_use_id: string; content?: string | Block[]; is_error?: boolean }
  | { type: "thinking" | "redacted_thinking" | "document" | string; [k: string]: unknown };

interface AnthropicRequest {
  model: string;
  system?: string | { type: "text"; text: string }[];
  messages: { role: "user" | "assistant"; content: string | Block[] }[];
  tools?: { name: string; description?: string; input_schema?: Record<string, unknown>; type?: string }[];
  tool_choice?: { type: "auto" | "any" | "none" | "tool"; name?: string };
  stream?: boolean;
  max_tokens?: number;
  metadata?: { user_id?: string };
  thinking?: { type: "enabled" | "disabled" | "adaptive" | string; budget_tokens?: number };
  output_config?: { effort?: string };
}

/** `output_config.effort` if given, else the extended-thinking budget. */
export function effortOf(body: Pick<AnthropicRequest, "thinking" | "output_config">): Effort | undefined {
  const e = normalizeEffort(body.output_config?.effort);
  if (e) return e;
  if (body.thinking?.type === "enabled") return effortFromBudget(body.thinking.budget_tokens) ?? "medium";
  return undefined;
}

export function toCore(body: AnthropicRequest): ChatRequest {
  const system = typeof body.system === "string" ? body.system : (body.system ?? []).map((b) => b.text).join("\n\n");
  const messages: Message[] = [];
  const toolNames = new Map<string, string>();

  for (const m of body.messages) {
    const blocks: Block[] = typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content;
    if (m.role === "assistant") {
      const text = blocks.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join("\n");
      const toolCalls = blocks
        .filter((b): b is Extract<Block, { type: "tool_use" }> => b.type === "tool_use")
        .map((b) => {
          toolNames.set(b.id, b.name);
          return { id: b.id, name: b.name, arguments: b.input ?? {} };
        });
      messages.push({ role: "assistant", content: text, toolCalls });
      continue;
    }
    // user: tool_results become tool messages (in order), the rest is user text and files.
    const user = { text: [] as string[], files: [] as Attachment[] };
    for (const b of blocks) {
      if (b.type === "tool_result") {
        const r = b as Extract<Block, { type: "tool_result" }>;
        const out = collect(typeof r.content === "string" ? [{ type: "text", text: r.content }] : (r.content ?? []));
        messages.push({
          role: "tool",
          toolCallId: r.tool_use_id,
          toolName: toolNames.get(r.tool_use_id),
          content: out.text.join("\n"),
          isError: r.is_error,
          ...(out.files.length ? { attachments: out.files } : {}),
        });
      } else {
        const out = collect([b]);
        user.text.push(...out.text);
        user.files.push(...out.files);
      }
    }
    if (user.text.length || user.files.length) {
      messages.push({ role: "user", content: user.text.join("\n"), ...(user.files.length ? { attachments: user.files } : {}) });
    }
  }

  return {
    model: body.model,
    system,
    messages,
    tools: (body.tools ?? [])
      .filter((t) => !t.type || t.type === "custom")
      .map((t) => ({ name: t.name, description: t.description, parameters: t.input_schema as never })),
    toolChoice: choice(body.tool_choice),
    effort: effortOf(body),
  };
}

type Source =
  | { type: "base64"; media_type: string; data: string }
  | { type: "text"; media_type?: string; data: string }
  | { type: "content"; content: string | Block[] }
  | { type: "url"; url: string }
  | { type: "file"; file_id: string };

/** Text and files from content blocks. Images and binary documents become attachments. */
function collect(blocks: Block[]): { text: string[]; files: Attachment[] } {
  const text: string[] = [];
  const files: Attachment[] = [];
  for (const b of blocks) {
    if (b.type === "text") {
      text.push((b as { text: string }).text);
      continue;
    }
    if (b.type !== "image" && b.type !== "document") continue;
    const src = (b as { source?: Source }).source;
    const t = (b as { title?: unknown }).title;
    const title = typeof t === "string" ? t : undefined;
    const kind = b.type;
    if (src?.type === "base64") files.push(fromBase64(src.media_type, src.data, title));
    else if (src?.type === "text") text.push(`[Document${title ? `: ${title}` : ""}]\n${src.data}\n[End of document]`);
    else if (src?.type === "content") {
      const inner = collect(typeof src.content === "string" ? [{ type: "text", text: src.content }] : src.content);
      text.push(`[Document${title ? `: ${title}` : ""}]\n${inner.text.join("\n")}\n[End of document]`);
      files.push(...inner.files);
    } else if (src?.type === "url") text.push(`[${kind} at ${src.url}]`);
    else text.push(`[${kind} omitted: this kind of source is not supported by cortana]`);
  }
  return { text, files };
}

/** Claude Code names its session in a header (and in metadata.user_id). */
export function sessionOf(req: Request, body: AnthropicRequest): string | undefined {
  const header = req.headers.get("x-claude-code-session-id");
  if (header) return header;
  const uid = body.metadata?.user_id;
  if (!uid) return undefined;
  try {
    const parsed = JSON.parse(uid) as { session_id?: string };
    if (parsed.session_id) return parsed.session_id;
  } catch {}
  return uid.match(/session_([0-9a-f-]{8,})/i)?.[1];
}

function choice(tc: AnthropicRequest["tool_choice"]): ToolChoice {
  switch (tc?.type) {
    case "any":
      return "required";
    case "none":
      return "none";
    case "tool":
      return { name: tc.name! };
    default:
      return "auto";
  }
}

export async function handleMessages(req: Request, engine: Engine, log: (m: string) => void): Promise<Response> {
  const body = (await req.json()) as AnthropicRequest;
  const core = { ...toCore(body), session: sessionOf(req, body) };
  const id = newId("msg_");
  const inputTokens = estimateTokens(renderPrompt(core));

  if (!body.stream) {
    const c = await engine.complete(core, { idPrefix: "toolu_", signal: req.signal });
    const content: unknown[] = [];
    if (c.text) content.push({ type: "text", text: c.text });
    for (const t of c.toolCalls) content.push({ type: "tool_use", id: t.id, name: t.name, input: t.arguments });
    return json({
      id,
      type: "message",
      role: "assistant",
      model: body.model,
      content,
      stop_reason: c.stopReason,
      stop_sequence: null,
      usage: { input_tokens: inputTokens, output_tokens: estimateTokens(JSON.stringify(content)) },
    });
  }

  const sse = sseStream(req.signal);
  const ev = (type: string, data: Record<string, unknown>) => sse.send({ type, ...data }, type);

  (async () => {
    let index = 0;
    let textOpen = false;
    let outChars = 0;
    try {
      ev("message_start", {
        message: {
          id,
          type: "message",
          role: "assistant",
          model: body.model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: inputTokens, output_tokens: 0 },
        },
      });
      const ping = setInterval(() => ev("ping", {}), 10_000);
      const c = await engine.complete(core, {
        idPrefix: "toolu_",
        signal: req.signal,
        onText: (delta) => {
          if (!textOpen) {
            ev("content_block_start", { index, content_block: { type: "text", text: "" } });
            textOpen = true;
          }
          outChars += delta.length;
          ev("content_block_delta", { index, delta: { type: "text_delta", text: delta } });
        },
      }).finally(() => clearInterval(ping));
      if (textOpen) ev("content_block_stop", { index: index++ });
      for (const t of c.toolCalls) {
        const args = JSON.stringify(t.arguments);
        outChars += args.length;
        ev("content_block_start", { index, content_block: { type: "tool_use", id: t.id, name: t.name, input: {} } });
        ev("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: args } });
        ev("content_block_stop", { index: index++ });
      }
      ev("message_delta", {
        delta: { stop_reason: c.stopReason, stop_sequence: null },
        usage: { output_tokens: Math.ceil(outChars / 4) },
      });
      ev("message_stop", {});
    } catch (e) {
      log(`error: ${(e as Error).message}`);
      const type = e instanceof CopilotBusyError ? "overloaded_error" : "api_error";
      ev("error", { error: { type, message: (e as Error).message } });
    } finally {
      sse.close();
    }
  })();

  return sse.response;
}

export async function handleCountTokens(req: Request): Promise<Response> {
  const body = (await req.json()) as AnthropicRequest;
  return json({ input_tokens: estimateTokens(renderPrompt(toCore(body))) });
}
