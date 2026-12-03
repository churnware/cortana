import { pickAttachments } from "./attachments.ts";
import { ChatMemory } from "./memory.ts";
import { modelList, resolveModel, type ModelPolicy } from "./models.ts";
import { renderDelta, renderEmptyNudge, renderPrompt, renderRepair, renderRepairFailed, type PromptOptions } from "./prompt.ts";
import { parseReply } from "./toolparse.ts";
import { CopilotBusyError, CopilotModelLimitError, type ChatBackend, type ChatRequest, type Completion } from "./types.ts";

export interface EngineOptions {
  prompt?: PromptOptions;
  /** Chars one Copilot chat may accumulate before a fresh chat is started; 0 = never reuse. */
  chatBudget?: number;
  /** Which Copilot model the "cortana" alias uses. */
  models?: ModelPolicy;
  log?: (msg: string) => void;
  /** Waits before re-sending a turn Copilot rejected as busy; one retry per entry. */
  busyRetryMs?: number[];
}

export interface CompleteOptions {
  /** Receives the assistant prose (never tool-call JSON) once the reply is parsed. */
  onText?: (text: string) => void;
  signal?: AbortSignal;
  /** Prefix for generated tool-call ids ("call_" for OpenAI, "toolu_" for Anthropic). */
  idPrefix?: string;
}

export interface Engine {
  complete(req: ChatRequest, opts?: CompleteOptions): Promise<Completion>;
  /** Model ids clients may request: the "cortana" alias first, then Copilot's own choices. */
  models(): { id: string; name: string }[];
}

export const DEFAULT_CHAT_BUDGET = 150_000;

/** Runs assistant turns through Copilot, continuing the current chat when the history allows. */
export function createEngine(backend: ChatBackend, cfg: EngineOptions = {}): Engine {
  const memory = new ChatMemory(cfg.chatBudget ?? DEFAULT_CHAT_BUDGET);
  const log = cfg.log ?? (() => {});

  const busyRetryMs = cfg.busyRetryMs ?? [5_000, 20_000];

  /** Copilot's "high traffic" bubble usually clears within seconds: retry in a fresh chat, then give up. */
  async function complete(req: ChatRequest, opts: CompleteOptions = {}): Promise<Completion> {
    let limitRetried = false;
    for (let attempt = 0; ; attempt++) {
      try {
        return await turn(req, opts);
      } catch (e) {
        // The backend now knows the model is spent and opens the retry on Auto; no need to wait.
        if (e instanceof CopilotModelLimitError && !limitRetried && !opts.signal?.aborted) {
          limitRetried = true;
          attempt--;
          log(`${e.message}; retrying on Copilot's Auto`);
          continue;
        }
        const wait = busyRetryMs[attempt];
        if (!(e instanceof CopilotBusyError) || wait === undefined || opts.signal?.aborted) throw e;
        log(`Copilot is busy; retrying in ${wait / 1000}s`);
        await Bun.sleep(wait);
        opts.signal?.throwIfAborted();
      }
    }
  }

  async function turn(req: ChatRequest, opts: CompleteOptions): Promise<Completion> {
    const idPrefix = opts.idPrefix ?? "call_";
    const tools = req.toolChoice === "none" ? [] : req.tools;
    const reuse = memory.match(req);
    const { model, why } = resolveModel(req.model, backend.models?.() ?? [], cfg.models);

    let used = reuse?.chatId;
    try {
      return await backend.withChat(
        async (chat) => {
          used = chat.id;
          // The backend decides whether the resume worked (another request may have taken the tab).
          const resumed = reuse !== null && !chat.fresh;
          // A continued chat already holds earlier files; upload only the new ones.
          const attachments = pickAttachments(resumed ? reuse.delta : req.messages);
          const attached = new Set(attachments.map((a) => a.name));
          const prompt = resumed
            ? renderDelta(reuse.delta, req, cfg.prompt, attached)
            : renderPrompt(req, cfg.prompt, attached);
          const using = model ? ` · ${model.label} (${why})` : "";
          log(resumed ? `continuing chat #${chat.id} (+${reuse.delta.length} message(s))${using}` : `new chat #${chat.id}${using}`);
          if (attachments.length) log(`attaching ${attachments.map((a) => a.name).join(", ")}`);

          let sent = prompt.length;
          let result = parseReply(await chat.send(prompt, { signal: opts.signal, attachments }), tools, idPrefix);

          if (result.errors.length && result.calls.length === 0 && !opts.signal?.aborted) {
            log(`repairing tool call: ${result.errors.join("; ")}`);
            const repair = renderRepair(result.errors);
            sent += repair.length;
            const fixed = parseReply(await chat.send(repair, { signal: opts.signal }), tools, idPrefix);
            if (fixed.calls.length) result = { text: result.text, calls: fixed.calls, errors: [] };
            else if (!opts.signal?.aborted) {
              // Never end the turn silently (or with just "I'll do X now"): say why nothing ran.
              const errors = fixed.errors.length ? fixed.errors : result.errors;
              log(`tool call still broken after repair: ${errors.join("; ")}`);
              const prose = [result.text, fixed.text].filter(Boolean).join("\n\n");
              result = { text: [prose, renderRepairFailed(errors)].filter(Boolean).join("\n\n"), calls: [], errors };
            }
          }

          // An empty reply would end the harness's turn silently (agents treat it as "done").
          if (!result.text && !result.calls.length && !result.errors.length && !opts.signal?.aborted) {
            log("empty reply; asking again");
            const nudge = renderEmptyNudge(tools.length > 0);
            sent += nudge.length;
            result = parseReply(await chat.send(nudge, { signal: opts.signal }), tools, idPrefix);
          }

          const completion: Completion = {
            text: result.text,
            toolCalls: result.calls,
            stopReason: result.calls.length ? "tool_use" : "end_turn",
          };
          memory.record(req, chat.id, resumed, sent, completion);
          if (completion.text) opts.onText?.(completion.text);
          return completion;
        },
        { resume: reuse?.chatId, signal: opts.signal, session: req.session, model },
      );
    } catch (e) {
      // A failed or aborted turn leaves its chat in an unknown state; other remembered chats are fine.
      memory.forget(used);
      throw e;
    }
  }

  function models() {
    return modelList(backend.models?.() ?? [], cfg.models?.model);
  }

  return { complete, models };
}
