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
  /** Most recently used last. Harnesses interleave side requests (titles, approvals), so keep a few. */
  private states: { chatId: number; header: string; history: string[]; chars: number }[] = [];

  /**
   * @param budget chars a chat may accumulate before a fresh one is started (0 disables reuse).
   * @param slots how many chats are remembered at once.
   */
  constructor(
    private budget: number,
    private slots = 4,
  ) {}

  /** The remembered chat whose history this request extends (the longest, if several do). */
  match(req: ChatRequest): { chatId: number; delta: Message[] } | null {
    const header = headerKey(req);
    let best: { chatId: number; delta: Message[]; len: number } | null = null;
    for (const s of this.states) {
      if (s.chars >= this.budget || s.header !== header || req.messages.length <= s.history.length) continue;
      if (best && best.len >= s.history.length) continue;
      if (!s.history.every((h, i) => fingerprint(req.messages[i]!) === h)) continue;
      const delta = req.messages.slice(s.history.length);
      // New assistant turns we did not produce mean the history was rewritten.
      if (delta.some((m) => m.role === "assistant")) continue;
      best = { chatId: s.chatId, delta, len: s.history.length };
    }
    return best && { chatId: best.chatId, delta: best.delta };
  }

  record(req: ChatRequest, chatId: number, resumed: boolean, sentChars: number, reply: Completion): void {
    const history = [...req.messages, { role: "assistant" as const, content: reply.text, toolCalls: reply.toolCalls }];
    const prior = resumed ? (this.states.find((s) => s.chatId === chatId)?.chars ?? 0) : 0;
    this.states = this.states.filter((s) => s.chatId !== chatId);
    this.states.push({ chatId, header: headerKey(req), history: history.map(fingerprint), chars: prior + sentChars });
    if (this.states.length > this.slots) this.states.shift();
  }

  /** Drop one chat (its state is unknown after a failed turn), or all of them. */
  forget(chatId?: number): void {
    this.states = chatId === undefined ? [] : this.states.filter((s) => s.chatId !== chatId);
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
