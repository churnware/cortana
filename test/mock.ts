import type { ChatBackend, ChatHandle, WithChatOptions } from "../src/core/types.ts";

/**
 * Scripted backend with the same chat semantics as the browser driver: resuming works only for
 * the current chat, and a failed turn makes the chat unresumable.
 */
export class MockBackend implements ChatBackend {
  prompts: string[] = [];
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
    try {
      return await fn({
        id,
        fresh,
        send: async (prompt) => {
          this.prompts.push(prompt);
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
