import type { ChatRequest, JSONSchema, Message, ToolCall, ToolChoice, ToolDef } from "./types.ts";

export interface PromptOptions {
  /** Max chars kept from a single tool description. */
  maxToolDescription?: number;
  /** Max chars kept from the most recent tool results. */
  maxToolResult?: number;
  /** Max chars kept from older tool results (all but the last `recentTurns`). */
  maxOldToolResult?: number;
  /** Number of trailing messages that keep full-size tool results and are never dropped. */
  recentTurns?: number;
  /** Total budget for the rendered prompt; oldest middle messages are elided past this. */
  maxChars?: number;
}

const DEFAULTS: Required<PromptOptions> = {
  maxToolDescription: 600,
  maxToolResult: 12_000,
  maxOldToolResult: 1_500,
  recentTurns: 6,
  maxChars: 120_000,
};

export const FENCE = "```";
export const TOOL_TAG = "tool_call";

/** Render a whole request into the single text message sent to Copilot. */
export function renderPrompt(req: ChatRequest, opts: PromptOptions = {}): string {
  const o = { ...DEFAULTS, ...opts };
  const useTools = req.tools.length > 0 && req.toolChoice !== "none";

  const head: string[] = [];
  head.push(
    "You are the reasoning engine behind a software-engineering agent. The agent's operator instructions, " +
      "available tools and conversation are below. You act as the ASSISTANT in that conversation.",
  );
  if (useTools) head.push(renderProtocol(req.tools, req.toolChoice, o.maxToolDescription));
  else head.push("No tools are available for this turn: answer directly.");
  if (req.system.trim()) head.push(section("OPERATOR INSTRUCTIONS", req.system.trim()));

  const headText = head.join("\n\n");
  const tail = renderTail(useTools, req.toolChoice);
  const budget = Math.max(2_000, o.maxChars - headText.length - tail.length);
  const transcript = renderTranscript(req.messages, o, budget);

  return [headText, section("CONVERSATION", transcript), tail].join("\n\n");
}

/** Follow-up message used when the previous reply contained a malformed tool call. */
export function renderRepair(errors: string[]): string {
  return [
    "Your previous reply contained an invalid tool call:",
    ...errors.map((e) => `- ${e}`),
    `Re-emit the corrected ${FENCE}${TOOL_TAG} block(s) only, with valid JSON and an existing tool name.`,
  ].join("\n");
}

function section(title: string, body: string): string {
  return `===== ${title} =====\n${body}\n===== END ${title} =====`;
}

function renderProtocol(tools: ToolDef[], choice: ToolChoice, maxDesc: number): string {
  const catalog = tools.map((t) => renderTool(t, maxDesc)).join("\n\n");
  const rules = [
    "You cannot run tools yourself; the agent runs them for you. To call a tool, write a fenced code block " +
      `tagged \`${TOOL_TAG}\` containing exactly one JSON object:`,
    "",
    `${FENCE}${TOOL_TAG}`,
    `{"name": "<tool name>", "arguments": {<arguments matching the tool's parameters>}}`,
    FENCE,
    "",
    "Rules:",
    `- You may write a short note before the calls, then any number of ${TOOL_TAG} blocks (they run in order).`,
    "- After your last tool call, STOP. Results arrive in the next message as TOOL_RESULT entries.",
    "- Never invent, predict or simulate tool results.",
    '- Arguments must be strict JSON: double quotes, newlines inside strings escaped as \\n, no comments.',
    "- When the task is done, or you need the user's input, reply in plain markdown with no tool calls.",
    "- Do not use your own built-in capabilities (web search, file generation, code interpreter, documents). " +
      "Only the tools listed here exist; file paths refer to the user's machine, which you reach only via tools.",
  ];
  return section("TOOL PROTOCOL", rules.join("\n")) + "\n\n" + section("TOOLS", catalog) + choiceLine(choice);
}

function choiceLine(choice: ToolChoice): string {
  if (choice === "required") return "\n\nFor this turn you MUST call at least one tool.";
  if (typeof choice === "object") return `\n\nFor this turn you MUST call the tool \`${choice.name}\`.`;
  return "";
}

/** Compact, signature-style rendering of a tool. */
export function renderTool(t: ToolDef, maxDesc: number): string {
  const lines = [`## ${t.name}`];
  const desc = clip(firstParagraphs(t.description ?? "", maxDesc), maxDesc);
  if (desc) lines.push(desc);
  const props = t.parameters?.properties ?? {};
  const required = new Set(t.parameters?.required ?? []);
  const names = Object.keys(props);
  if (names.length === 0) lines.push("Parameters: none");
  else {
    lines.push("Parameters:");
    for (const n of names) {
      const p = props[n]!;
      const pd = p.description ? ` — ${clip(oneLine(p.description), 200)}` : "";
      lines.push(`- ${n}${required.has(n) ? "" : "?"}: ${typeOf(p)}${pd}`);
    }
  }
  return lines.join("\n");
}

function typeOf(s: JSONSchema, depth = 0): string {
  if (s.enum) return s.enum.map((v) => JSON.stringify(v)).join(" | ");
  const alts = s.anyOf ?? s.oneOf;
  if (alts) return alts.map((a) => typeOf(a, depth + 1)).join(" | ");
  const t = Array.isArray(s.type) ? s.type.join(" | ") : s.type;
  if (t === "array") return `${s.items ? typeOf(s.items, depth + 1) : "any"}[]`;
  if (t === "object" || (!t && s.properties)) {
    if (!s.properties || depth > 2) return "object";
    const req = new Set(s.required ?? []);
    const inner = Object.entries(s.properties)
      .map(([k, v]) => `${k}${req.has(k) ? "" : "?"}: ${typeOf(v, depth + 1)}`)
      .join(", ");
    return `{ ${inner} }`;
  }
  return t ?? "any";
}

function renderTranscript(messages: Message[], o: Required<PromptOptions>, budget: number): string {
  const recentFrom = Math.max(0, messages.length - o.recentTurns);
  const rendered = messages.map((m, i) => renderMessage(m, i >= recentFrom ? o.maxToolResult : o.maxOldToolResult));

  let total = rendered.reduce((n, r) => n + r.length + 2, 0);
  if (total <= budget) return rendered.join("\n\n");

  // Elide oldest messages after the first (the original task), keeping the recent tail.
  const keep = new Array(rendered.length).fill(true);
  let dropped = 0;
  for (let i = 1; i < recentFrom && total > budget; i++) {
    keep[i] = false;
    total -= rendered[i]!.length + 2;
    dropped++;
  }
  const out: string[] = [];
  rendered.forEach((r, i) => {
    if (keep[i]) out.push(r);
    else if (i === 1 || keep[i - 1]) out.push(`[... ${dropped} earlier message(s) omitted for length ...]`);
  });
  return out.join("\n\n");
}

function renderMessage(m: Message, maxResult: number): string {
  switch (m.role) {
    case "user":
      return `[USER]\n${m.content}`;
    case "assistant": {
      const parts = [`[ASSISTANT]`];
      if (m.content.trim()) parts.push(m.content.trim());
      for (const c of m.toolCalls ?? []) parts.push(renderCall(c));
      return parts.join("\n");
    }
    case "tool": {
      const attrs = [`id=${m.toolCallId}`, m.toolName ? `name=${m.toolName}` : "", m.isError ? "error=true" : ""]
        .filter(Boolean)
        .join(" ");
      return `[TOOL_RESULT ${attrs}]\n${clipMiddle(m.content, maxResult)}\n[/TOOL_RESULT]`;
    }
  }
}

export function renderCall(c: ToolCall): string {
  return `${FENCE}${TOOL_TAG}\n${JSON.stringify({ name: c.name, arguments: c.arguments })}\n${FENCE}`;
}

function renderTail(useTools: boolean, choice: ToolChoice): string {
  const reminder = useTools
    ? `Reply now as the ASSISTANT to the latest message. To act, emit ${FENCE}${TOOL_TAG} blocks and stop; ` +
      "otherwise answer in plain markdown." +
      (choice === "required" || typeof choice === "object" ? " A tool call is required this turn." : "")
    : "Reply now as the ASSISTANT to the latest message.";
  return section("YOUR TURN", reminder);
}

function firstParagraphs(s: string, max: number): string {
  const paras = s.trim().split(/\n\s*\n/);
  let out = "";
  for (const p of paras) {
    if (out && out.length + p.length > max) break;
    out += (out ? "\n\n" : "") + p;
  }
  return out;
}

function oneLine(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

export function clip(s: string, max: number): string {
  return s.length <= max ? s : s.slice(0, max - 1).trimEnd() + "…";
}

export function clipMiddle(s: string, max: number): string {
  if (s.length <= max) return s;
  const keepHead = Math.floor(max * 0.6);
  const keepTail = max - keepHead;
  const omitted = s.length - keepHead - keepTail;
  return `${s.slice(0, keepHead)}\n[... ${omitted} chars omitted ...]\n${s.slice(s.length - keepTail)}`;
}
