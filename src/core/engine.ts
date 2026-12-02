import { renderPrompt, renderRepair, type PromptOptions } from "./prompt.ts";
import { parseReply } from "./toolparse.ts";
import type { ChatBackend, ChatRequest, Completion } from "./types.ts";

export interface CompleteOptions {
  /** Receives the assistant prose (never tool-call JSON) once the reply is parsed. */
  onText?: (text: string) => void;
  signal?: AbortSignal;
  /** Prefix for generated tool-call ids ("call_" for OpenAI, "toolu_" for Anthropic). */
  idPrefix?: string;
  prompt?: PromptOptions;
  log?: (msg: string) => void;
}

/** Run one assistant turn through Copilot and turn its reply into text + tool calls. */
export async function complete(req: ChatRequest, backend: ChatBackend, opts: CompleteOptions = {}): Promise<Completion> {
  const prompt = renderPrompt(req, opts.prompt);
  const idPrefix = opts.idPrefix ?? "call_";
  const tools = req.toolChoice === "none" ? [] : req.tools;

  return backend.withChat(async (chat) => {
    let result = parseReply(await chat.send(prompt, { signal: opts.signal }), tools, idPrefix);

    if (result.errors.length && result.calls.length === 0 && !opts.signal?.aborted) {
      opts.log?.(`repairing tool call: ${result.errors.join("; ")}`);
      const fixed = parseReply(await chat.send(renderRepair(result.errors), { signal: opts.signal }), tools, idPrefix);
      if (fixed.calls.length) result = { text: result.text, calls: fixed.calls, errors: [] };
    }

    if (result.text) opts.onText?.(result.text);
    return {
      text: result.text,
      toolCalls: result.calls,
      stopReason: result.calls.length ? "tool_use" : "end_turn",
    };
  }, opts.signal);
}
