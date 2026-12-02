import type { ChatBackend, ChatHandle } from "../src/core/types.ts";

/** Scripted backend: each send() pops the next reply and streams it in small chunks. */
export class MockBackend implements ChatBackend {
  prompts: string[] = [];
  chats = 0;
  constructor(public replies: string[]) {}

  async withChat<T>(fn: (chat: ChatHandle) => Promise<T>): Promise<T> {
    this.chats++;
    return fn({
      send: async (prompt, opts) => {
        this.prompts.push(prompt);
        const reply = this.replies.shift();
        if (reply === undefined) throw new Error("MockBackend: no reply left");
        for (let i = 7; i < reply.length; i += 7) opts?.onText?.(reply.slice(0, i));
        opts?.onText?.(reply);
        return reply;
      },
    });
  }
}
