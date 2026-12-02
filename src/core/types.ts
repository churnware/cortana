/** Harness-neutral conversation model shared by every API adapter. */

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

export type Message =
  | { role: "user"; content: string }
  | { role: "assistant"; content: string; toolCalls?: ToolCall[] }
  | { role: "tool"; toolCallId: string; toolName?: string; content: string; isError?: boolean };

export type ToolChoice = "auto" | "none" | "required" | { name: string };

export interface ChatRequest {
  model: string;
  system: string;
  messages: Message[];
  tools: ToolDef[];
  toolChoice: ToolChoice;
}

export type StopReason = "end_turn" | "tool_use";

export interface Completion {
  text: string;
  toolCalls: ToolCall[];
  stopReason: StopReason;
}

/** A single Copilot conversation; may receive several messages (e.g. a repair turn). */
export interface ChatHandle {
  /**
   * Send a message and resolve with the full reply text (markdown).
   * `onText` receives the cumulative reply text as it streams.
   */
  send(prompt: string, opts?: { onText?: (fullText: string) => void; signal?: AbortSignal }): Promise<string>;
}

/** Something that can open a fresh chat: the browser driver, or a mock in tests. */
export interface ChatBackend {
  withChat<T>(fn: (chat: ChatHandle) => Promise<T>, signal?: AbortSignal): Promise<T>;
}
