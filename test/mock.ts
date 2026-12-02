import type { ModelInfo } from "../src/core/models.ts";
import { CopilotBusyError, CopilotModelLimitError, type Attachment, type ChatBackend, type ChatHandle, type WithChatOptions } from "../src/core/types.ts";

/** Scripted reply that makes the mock fail the way an overloaded Copilot does. */
export const BUSY = "<<copilot busy>>";
/** Scripted reply that makes the mock fail the way Copilot does once a model's daily allowance is spent. */
export const LIMIT = "<<model limit>>";

/**
 * Scripted backend with the same chat semantics as the browser driver: any earlier chat can be
 * resumed (the driver reopens it by URL) until the tab is disturbed, and a failed turn makes the
 * chat unresumable.
 */
export class MockBackend implements ChatBackend {
  prompts: string[] = [];
  /** Files sent with each prompt (same order as `prompts`). */
  files: Attachment[][] = [];
  sessions: (string | undefined)[] = [];
  /** For each withChat call: the chat id and whether it was fresh. */
  chats: { id: number; fresh: boolean; model?: string }[] = [];
  /** What the model picker offers; empty = no picker. */
  catalog: ModelInfo[] = [];
  /** Resumable chats and the model each was opened with. */
  private open = new Map<number, string>();
  private seq = 0;
  constructor(public replies: string[] = []) {}

  models(): ModelInfo[] {
    return this.catalog;
  }

  /** Simulate something else taking over the tab (another conversation, a reload). */
  disturb() {
    this.open.clear();
  }

  async withChat<T>(fn: (chat: ChatHandle) => Promise<T>, opts: WithChatOptions = {}): Promise<T> {
    const model = opts.model?.id ?? "";
    const fresh = !(opts.resume && this.open.get(opts.resume) === model);
    const id = fresh ? ++this.seq : opts.resume!;
    this.open.set(id, model);
    this.chats.push({ id, fresh, model: opts.model?.id });
    this.sessions.push(opts.session);
    try {
      return await fn({
        id,
        fresh,
        send: async (prompt, o) => {
          this.prompts.push(prompt);
          this.files.push(o?.attachments ?? []);
          const reply = this.replies.shift();
          if (reply === undefined) throw new Error("MockBackend: no reply left");
          if (reply === BUSY) throw new CopilotBusyError();
          if (reply === LIMIT) throw new CopilotModelLimitError("GPT 6.2 Sol");
          return reply;
        },
      });
    } catch (e) {
      this.open.delete(id);
      throw e;
    }
  }
}
