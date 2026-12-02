/** Harness-neutral conversation model shared by every API adapter. */
import type { Effort, ModelInfo } from "./models.ts";

export type JSONSchema = {
  type?: string | string[];
  description?: string;
  properties?: Record<string, JSONSchema>;
  required?: string[];
  items?: JSONSchema;
  enum?: unknown[];
  anyOf?: JSONSchema[];
  oneOf?: JSONSchema[];
  default?: unknown;
  [k: string]: unknown;
};

export interface ToolDef {
  name: string;
  description?: string;
  parameters?: JSONSchema;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

/** A file (image, PDF, ...) that came with a user message or tool result. */
export interface Attachment {
  /** Unique, stable file name (includes a content hash). */
  name: string;
  mimeType: string;
  data: Uint8Array;
}

export type Message =
  | { role: "user"; content: string; attachments?: Attachment[] }
  | { role: "assistant"; content: string; toolCalls?: ToolCall[] }
  | { role: "tool"; toolCallId: string; toolName?: string; content: string; isError?: boolean; attachments?: Attachment[] };

export type ToolChoice = "auto" | "none" | "required" | { name: string };

export interface ChatRequest {
  model: string;
  system: string;
  messages: Message[];
  tools: ToolDef[];
  toolChoice: ToolChoice;
  /** The harness's own session id (e.g. Claude Code's), used to file uploads per session. */
  session?: string;
  /** Reasoning effort the client asked for, if any. */
  effort?: Effort;
}

/** Copilot answered with a service error (e.g. "experiencing high traffic") instead of a reply. */
export class CopilotBusyError extends Error {
  constructor(message = "Copilot is busy (it reported high traffic); try again shortly") {
    super(message);
    this.name = "CopilotBusyError";
  }
}

/**
 * Copilot said the requested model's daily allowance is used up and gave no reply. The driver
 * remembers the model as exhausted, so a retry runs on Copilot's Auto instead.
 */
export class CopilotModelLimitError extends Error {
  constructor(readonly model: string) {
    super(`Copilot's daily allowance for ${model} is used up`);
    this.name = "CopilotModelLimitError";
  }
}

export type StopReason = "end_turn" | "tool_use";

export interface Completion {
  text: string;
  toolCalls: ToolCall[];
  stopReason: StopReason;
}

/** A single Copilot conversation; may receive several messages. */
export interface ChatHandle {
  /** Identifies this chat so a later request can ask to resume it. */
  readonly id: number;
  /** True if this is a brand-new, empty chat (the requested resume was not possible or not asked for). */
  readonly fresh: boolean;
  /** Send a message and resolve with the full reply text (markdown). */
  send(prompt: string, opts?: SendOptions): Promise<string>;
}

export interface SendOptions {
  signal?: AbortSignal;
  /** Files uploaded with this message. */
  attachments?: Attachment[];
}

export interface WithChatOptions {
  /** Continue this chat if it is still current and usable; otherwise a fresh chat is opened. */
  resume?: number;
  signal?: AbortSignal;
  /** Harness session the turn belongs to; uploads are filed under it. */
  session?: string;
  /** Copilot model/mode for the chat. A chat opened with a different one is not resumed. */
  model?: ModelInfo;
}

/** Something that hosts Copilot chats: the browser driver, or a mock in tests. */
export interface ChatBackend {
  withChat<T>(fn: (chat: ChatHandle) => Promise<T>, opts?: WithChatOptions): Promise<T>;
  /** Choices Copilot's model picker offers (empty if unknown). */
  models?(): ModelInfo[];
}
