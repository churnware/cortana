import { renderPrompt, renderRepair, type PromptOptions } from "./prompt.ts";
import { parseReply, ProseStreamer } from "./toolparse.ts";
import type { ChatBackend, ChatRequest, Completion } from "./types.ts";

export interface CompleteOptions {
  /** Receives prose deltas as they stream (never tool-call JSON). */
  onText?: (delta: string) => void;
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
    const streamer = new ProseStreamer();
    const reply = await chat.send(prompt, {
      signal: opts.signal,
      onText: opts.onText ? (full) => emit(streamer.push(full)) : undefined,
    });
    let result = parseReply(reply, tools, idPrefix);

    if (result.errors.length && result.calls.length === 0 && !opts.signal?.aborted) {
      opts.log?.(`repairing tool call: ${result.errors.join("; ")}`);
      const fixed = parseReply(await chat.send(renderRepair(result.errors), { signal: opts.signal }), tools, idPrefix);
      if (fixed.calls.length) result = { text: result.text, calls: fixed.calls, errors: [] };
    }

    // Flush prose the streamer held back (a trailing partial fence that never became a tool call).
    if (opts.onText && !streamer.sawToolCall) emit(streamer.rest(reply));

    return {
      text: result.text,
      toolCalls: result.calls,
      stopReason: result.calls.length ? "tool_use" : "end_turn",
    };
  }, opts.signal);

  function emit(delta: string) {
    if (delta) opts.onText!(delta);
  }
}
