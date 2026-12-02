import type { Engine } from "../core/engine.ts";
import { renderPrompt } from "../core/prompt.ts";
import { newId } from "../core/toolparse.ts";
import { fromDataUrl } from "../core/attachments.ts";
import { normalizeEffort } from "../core/models.ts";
import type { Attachment, ChatRequest, Message, ToolChoice } from "../core/types.ts";
import { estimateTokens, json, sseStream } from "./sse.ts";

type Part = { type: "text"; text: string } | { type: "image_url" | string; [k: string]: unknown };

interface OpenAIMessage {
  role: "system" | "developer" | "user" | "assistant" | "tool";
  content?: string | Part[] | null;
  tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
  name?: string;
}

interface OpenAIRequest {
  model: string;
  messages: OpenAIMessage[];
  tools?: { type: "function"; function: { name: string; description?: string; parameters?: Record<string, unknown> } }[];
  tool_choice?: "auto" | "none" | "required" | { type: "function"; function: { name: string } };
  stream?: boolean;
  stream_options?: { include_usage?: boolean };
  user?: string;
  /** Chat Completions spelling; the Responses API nests it as reasoning.effort. */
  reasoning_effort?: string;
  reasoning?: { effort?: string };
}

function text(c: OpenAIMessage["content"]): string {
  return parts(c).text;
}

/** Text and files of a message. Data-URL images and files become attachments. */
function parts(c: OpenAIMessage["content"]): { text: string; files: Attachment[] } {
  if (!c) return { text: "", files: [] };
  if (typeof c === "string") return { text: c, files: [] };
  const text: string[] = [];
  const files: Attachment[] = [];
  for (const p of c) {
    if (p.type === "text") text.push((p as { text: string }).text);
    else if (p.type === "image_url") {
      const raw = (p as { image_url?: string | { url?: string } }).image_url;
      const url = typeof raw === "string" ? raw : (raw?.url ?? "");
      const a = fromDataUrl(url);
      if (a) files.push(a);
      else text.push(`[image at ${url}]`);
    } else if (p.type === "file") {
      const f = (p as { file?: { file_data?: string; filename?: string } }).file;
      const a = f?.file_data ? fromDataUrl(f.file_data, f.filename) : null;
      if (a) files.push(a);
      else text.push(`[file${f?.filename ? ` ${f.filename}` : ""} omitted: only inline file data is supported by cortana]`);
    } else text.push(`[${p.type} omitted: not supported by cortana]`);
  }
  return { text: text.join("\n"), files };
}

const withFiles = (files: Attachment[]) => (files.length ? { attachments: files } : {});

/** OpenAI-compatible clients have no standard session id; accept the common headers. */
export function sessionOf(req: Request, body: OpenAIRequest): string | undefined {
  return (
    req.headers.get("x-session-id") ??
    req.headers.get("x-session-affinity") ??
    req.headers.get("x-claude-code-session-id") ??
    body.user ??
    undefined
  );
}

export function toCore(body: OpenAIRequest): ChatRequest {
  const system: string[] = [];
  const messages: Message[] = [];
  const toolNames = new Map<string, string>();
  for (const m of body.messages) {
    switch (m.role) {
      case "system":
      case "developer":
        system.push(text(m.content));
        break;
      case "user": {
        const { text, files } = parts(m.content);
        messages.push({ role: "user", content: text, ...withFiles(files) });
        break;
      }
      case "assistant":
        messages.push({
          role: "assistant",
          content: text(m.content),
          toolCalls: (m.tool_calls ?? []).map((t) => {
            toolNames.set(t.id, t.function.name);
            let args: Record<string, unknown> = {};
            try {
              args = JSON.parse(t.function.arguments || "{}");
            } catch {
              args = { raw: t.function.arguments };
            }
            return { id: t.id, name: t.function.name, arguments: args };
          }),
        });
        break;
      case "tool": {
        const { text, files } = parts(m.content);
        messages.push({
          role: "tool",
          toolCallId: m.tool_call_id ?? "",
          toolName: m.name ?? toolNames.get(m.tool_call_id ?? ""),
          content: text,
          ...withFiles(files),
        });
        break;
      }
    }
  }
  return {
    model: body.model,
    system: system.join("\n\n"),
    messages,
    tools: (body.tools ?? []).map((t) => ({
      name: t.function.name,
      description: t.function.description,
      parameters: t.function.parameters as never,
    })),
    toolChoice: choice(body.tool_choice),
    effort: normalizeEffort(body.reasoning_effort ?? body.reasoning?.effort),
  };
}

function choice(tc: OpenAIRequest["tool_choice"]): ToolChoice {
  if (!tc || tc === "auto") return "auto";
  if (tc === "none" || tc === "required") return tc;
  return { name: tc.function.name };
}

export async function handleChatCompletions(req: Request, engine: Engine, log: (m: string) => void): Promise<Response> {
  const body = (await req.json()) as OpenAIRequest;
  const core = { ...toCore(body), session: sessionOf(req, body) };
  const id = newId("chatcmpl-");
  const created = Math.floor(Date.now() / 1000);
  const promptTokens = estimateTokens(renderPrompt(core));
  const finish = (n: number) => (n ? "tool_calls" : "stop");
  const toolCalls = (calls: { id: string; name: string; arguments: Record<string, unknown> }[]) =>
    calls.map((t, i) => ({ index: i, id: t.id, type: "function", function: { name: t.name, arguments: JSON.stringify(t.arguments) } }));

  if (!body.stream) {
    const c = await engine.complete(core, { idPrefix: "call_", signal: req.signal });
    const completionTokens = estimateTokens(c.text + JSON.stringify(c.toolCalls));
    return json({
      id,
      object: "chat.completion",
      created,
      model: body.model,
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: c.text || null,
            ...(c.toolCalls.length ? { tool_calls: toolCalls(c.toolCalls).map(({ index, ...t }) => t) } : {}),
          },
          finish_reason: finish(c.toolCalls.length),
        },
      ],
      usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: promptTokens + completionTokens },
    });
  }

  const sse = sseStream(req.signal);
  const chunk = (delta: unknown, finish_reason: string | null = null, extra: Record<string, unknown> = {}) =>
    sse.send({ id, object: "chat.completion.chunk", created, model: body.model, choices: [{ index: 0, delta, finish_reason }], ...extra });

  (async () => {
    let outChars = 0;
    try {
      chunk({ role: "assistant", content: "" });
      const c = await engine.complete(core, {
        idPrefix: "call_",
        signal: req.signal,
        onText: (d) => {
          outChars += d.length;
          chunk({ content: d });
        },
      });
      if (c.toolCalls.length) {
        outChars += JSON.stringify(c.toolCalls).length;
        chunk({ tool_calls: toolCalls(c.toolCalls) });
      }
      chunk({}, finish(c.toolCalls.length));
      if (body.stream_options?.include_usage) {
        const completionTokens = Math.ceil(outChars / 4);
        sse.send({
          id,
          object: "chat.completion.chunk",
          created,
          model: body.model,
          choices: [],
          usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: promptTokens + completionTokens },
        });
      }
      sse.send("[DONE]");
    } catch (e) {
      log(`error: ${(e as Error).message}`);
      sse.send({ error: { message: (e as Error).message, type: "server_error" } });
    } finally {
      sse.close();
    }
  })();

  return sse.response;
}
