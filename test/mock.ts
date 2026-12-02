import type { Attachment, ChatBackend, ChatHandle, WithChatOptions } from "../src/core/types.ts";

/**
 * Scripted backend with the same chat semantics as the browser driver: resuming works only for
 * the current chat, and a failed turn makes the chat unresumable.
 */
export class MockBackend implements ChatBackend {
  prompts: string[] = [];
  /** Files sent with each prompt (same order as `prompts`). */
  files: Attachment[][] = [];
  sessions: (string | undefined)[] = [];
  /** For each withChat call: the chat id and whether it was fresh. */
  chats: { id: number; fresh: boolean }[] = [];
  private current = 0;
  private seq = 0;
  constructor(public replies: string[] = []) {}

  /** Simulate something else taking over the tab (another conversation, a reload). */
  disturb() {
    this.current = 0;
  }

  async withChat<T>(fn: (chat: ChatHandle) => Promise<T>, opts: WithChatOptions = {}): Promise<T> {
    const fresh = !(opts.resume && opts.resume === this.current);
    if (fresh) this.current = ++this.seq;
    const id = this.current;
    this.chats.push({ id, fresh });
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
          return reply;
        },
      });
    } catch (e) {
      this.current = 0;
      throw e;
    }
  }
}
