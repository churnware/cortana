import { pickAttachments } from "./attachments.ts";
import { ChatMemory } from "./memory.ts";
import { DEFAULT_MODEL_ID, resolveModel, type ModelInfo, type ModelPolicy } from "./models.ts";
import { renderDelta, renderPrompt, renderRepair, type PromptOptions } from "./prompt.ts";
import { parseReply } from "./toolparse.ts";
import type { ChatBackend, ChatRequest, Completion } from "./types.ts";

export interface EngineOptions {
  prompt?: PromptOptions;
  /** Chars one Copilot chat may accumulate before a fresh chat is started; 0 = never reuse. */
  chatBudget?: number;
  /** Which Copilot model the "cortana" alias uses, and whether effort may pick Think deeper. */
  models?: ModelPolicy;
  log?: (msg: string) => void;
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

  async function complete(req: ChatRequest, opts: CompleteOptions = {}): Promise<Completion> {
    const idPrefix = opts.idPrefix ?? "call_";
    const tools = req.toolChoice === "none" ? [] : req.tools;
    const reuse = memory.match(req);
    const { model, why } = resolveModel(req.model, req.effort, backend.models?.() ?? [], cfg.models);

    try {
      return await backend.withChat(
        async (chat) => {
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
      // A failed or aborted turn leaves the chat in an unknown state.
      memory.forget();
      throw e;
    }
  }

  function models() {
    const catalog: ModelInfo[] = backend.models?.() ?? [];
    const def = catalog.find((m) => m.id === cfg.models?.model);
    return [
      { id: DEFAULT_MODEL_ID, name: `Copilot (${def?.label ?? "default"})` },
      ...catalog.map((m) => ({ id: m.id, name: m.group ? `${m.label} (${m.group.provider ?? m.group.label})` : m.label })),
    ];
  }

  return { complete, models };
}
