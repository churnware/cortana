import type { Engine } from "../core/engine.ts";
import { renderPrompt } from "../core/prompt.ts";
import { newId } from "../core/toolparse.ts";
import type { ChatRequest, Message, ToolChoice } from "../core/types.ts";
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
    // user: tool_results become tool messages (in order), the rest is user text.
    const text: string[] = [];
    for (const b of blocks) {
      if (b.type === "tool_result") {
        const r = b as Extract<Block, { type: "tool_result" }>;
        messages.push({
          role: "tool",
          toolCallId: r.tool_use_id,
          toolName: toolNames.get(r.tool_use_id),
          content: flatten(r.content),
          isError: r.is_error,
        });
      } else if (b.type === "text") text.push((b as { text: string }).text);
      else if (b.type === "image") text.push("[image omitted: not supported by cortana]");
      else if (b.type === "document") text.push("[document omitted: not supported by cortana]");
    }
    if (text.length) messages.push({ role: "user", content: text.join("\n") });
  }

  return {
    model: body.model,
    system,
    messages,
    tools: (body.tools ?? [])
      .filter((t) => !t.type || t.type === "custom")
      .map((t) => ({ name: t.name, description: t.description, parameters: t.input_schema as never })),
    toolChoice: choice(body.tool_choice),
  };
}

function flatten(c: string | Block[] | undefined): string {
  if (c === undefined) return "";
  if (typeof c === "string") return c;
  return c
    .map((b) => (b.type === "text" ? (b as { text: string }).text : b.type === "image" ? "[image omitted]" : ""))
    .filter(Boolean)
    .join("\n");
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
  const core = toCore(body);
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
      ev("error", { error: { type: "api_error", message: (e as Error).message } });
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
