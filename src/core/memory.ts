import type { ChatRequest, Completion, Message } from "./types.ts";

/**
 * Remembers what the current Copilot chat already contains, so a follow-up request that merely
 * extends that history (tool results, a new user message) can be sent as just the new part.
 *
 * Harnesses resend the full history every time. A request "extends" the chat when its system
 * prompt and tools are unchanged and its messages start with exactly what the chat has seen,
 * including the assistant turn cortana returned. Anything else (edits, compaction, a different
 * conversation, an error) falls back to a fresh chat with the full prompt.
 */
export class ChatMemory {
  private state?: { chatId: number; header: string; history: string[]; chars: number };

  /** @param budget chars a chat may accumulate before a fresh one is started (0 disables reuse). */
  constructor(private budget: number) {}

  match(req: ChatRequest): { chatId: number; delta: Message[] } | null {
    const s = this.state;
    if (!s || s.chars >= this.budget) return null;
    if (headerKey(req) !== s.header || req.messages.length <= s.history.length) return null;
    for (let i = 0; i < s.history.length; i++) if (fingerprint(req.messages[i]!) !== s.history[i]) return null;
    const delta = req.messages.slice(s.history.length);
    // New assistant turns we did not produce mean the history was rewritten.
    if (delta.some((m) => m.role === "assistant")) return null;
    return { chatId: s.chatId, delta };
  }

  record(req: ChatRequest, chatId: number, resumed: boolean, sentChars: number, reply: Completion): void {
    const history = [...req.messages, { role: "assistant" as const, content: reply.text, toolCalls: reply.toolCalls }];
    const prior = resumed && this.state?.chatId === chatId ? this.state.chars : 0;
    this.state = { chatId, header: headerKey(req), history: history.map(fingerprint), chars: prior + sentChars };
  }

  forget(): void {
    this.state = undefined;
  }
}

function headerKey(req: ChatRequest): string {
  return hash(req.system + "\u0000" + JSON.stringify(req.tools));
}

/**
 * Identity of a message for prefix matching. Assistant turns are compared by trimmed text and
 * tool-call ids/names only, since harnesses may re-serialize arguments.
 */
function fingerprint(m: Message): string {
  switch (m.role) {
    case "user":
      return hash(`u\u0000${m.content}\u0000${files(m.attachments)}`);
    case "tool":
      return hash(`t\u0000${m.toolCallId}\u0000${m.isError ? 1 : 0}\u0000${m.content}\u0000${files(m.attachments)}`);
    case "assistant":
      return hash(`a\u0000${m.content.trim()}\u0000${(m.toolCalls ?? []).map((c) => `${c.id}:${c.name}`).join(",")}`);
  }
}

/** Attachment names embed a content hash, so names alone identify the files. */
function files(list?: { name: string }[]): string {
  return (list ?? []).map((a) => a.name).join(",");
}

function hash(s: string): string {
  return Bun.hash(s).toString(36);
}
