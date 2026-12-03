import { effortLine } from "./models.ts";
import type { ChatRequest, JSONSchema, Message, ToolCall, ToolChoice, ToolDef } from "./types.ts";

export interface PromptOptions {
  /** Max chars kept from a single tool description. */
  maxToolDescription?: number;
  /**
   * Budget for the whole action catalog. Harnesses with many tools (VS Code's agent sends 80+)
   * get shorter descriptions, then bare signatures, until the catalog fits.
   */
  maxToolCatalog?: number;
  /** Max chars kept from the most recent tool results. */
  maxToolResult?: number;
  /** Max chars kept from older tool results (all but the last `recentTurns`). */
  maxOldToolResult?: number;
  /** Number of trailing messages that keep full-size tool results and are never dropped. */
  recentTurns?: number;
  /** Total budget for the rendered prompt; oldest middle messages are elided past this. */
  maxChars?: number;
  /** Max chars kept from a string argument of a recent past tool call (e.g. file content). */
  maxCallArg?: number;
  /** Same, for older past tool calls. */
  maxOldCallArg?: number;
}

const DEFAULTS: Required<PromptOptions> = {
  maxToolDescription: 600,
  maxToolCatalog: 30_000,
  maxToolResult: 12_000,
  maxOldToolResult: 1_500,
  maxCallArg: 2_000,
  maxOldCallArg: 200,
  recentTurns: 6,
  maxChars: 120_000,
};

export const FENCE = "```";
export const TOOL_TAG = "tool_call";

/** Render a whole request into the single text message sent to Copilot. */
export function renderPrompt(req: ChatRequest, opts: PromptOptions = {}, attached?: AttachedSet): string {
  const o = { ...DEFAULTS, ...opts };
  const useTools = req.tools.length > 0 && req.toolChoice !== "none";

  const head: string[] = [
    "Hi Copilot! I'm working on a software project on my computer and would like your help as my coding " +
      "assistant. You can't reach my machine directly, so we'll work as a team: you tell me which actions to " +
      "run, I run them and give you the results.",
  ];
  const effort = effortLine(req.effort);
  if (effort) head.push(effort);
  if (useTools) head.push(renderProtocol(req.tools, req.toolChoice, o));
  else head.push("For this message, please just answer directly.");
  if (req.system.trim()) head.push(section("Guidelines from my coding tool", req.system.trim()));

  const headText = head.join("\n\n");
  const tail = renderTail(req.messages, useTools, req.toolChoice);
  const budget = Math.max(2_000, o.maxChars - headText.length - tail.length);
  const transcript = renderTranscript(req.messages, o, budget, attached);

  return [headText, section("Our conversation so far", transcript), tail].join("\n\n");
}

/**
 * Follow-up message for a chat that already holds the earlier conversation: only the messages
 * that arrived since our last reply (tool results, new user input) plus the closing ask.
 */
export function renderDelta(delta: Message[], req: ChatRequest, opts: PromptOptions = {}, attached?: AttachedSet): string {
  const o = { ...DEFAULTS, ...opts };
  const useTools = req.tools.length > 0 && req.toolChoice !== "none";
  const body = mergeUserRuns(delta)
    .map((m) => renderMessage(m, o.maxToolResult, o.maxCallArg, attached))
    .join("\n\n");
  return [body, renderTail(req.messages, useTools, req.toolChoice)].join("\n\n");
}

/** Follow-up message used when the previous reply contained a malformed tool call. */
export function renderRepair(errors: string[]): string {
  const cutOff = errors.some((e) => /unbalanced|truncated/i.test(e));
  return [
    `Thanks! Your last ${TOOL_TAG} block didn't work:`,
    ...errors.map((e) => `- ${e}`),
    `Could you send the corrected ${TOOL_TAG} block(s) again? Valid JSON, and one of the listed action names.`,
    // Copilot caps reply length: resending the same huge call gets cut off at the same place.
    ...(cutOff
      ? [
          "It looks like your reply was cut off before the block ended, probably because it was too long. " +
            "Please split the work into smaller steps: one short action now (for example one file per write), the rest after I send the result.",
        ]
      : []),
  ].join("\n");
}

/** Note returned to the client when a tool call stayed broken after the repair turn. */
export function renderRepairFailed(errors: string[]): string {
  return `[cortana] Copilot's tool call could not be used, even after asking it to resend: ${errors.join("; ")}. Ask it to continue in smaller steps.`;
}

/** Follow-up message used when the previous reply came through empty. */
export function renderEmptyNudge(useTools: boolean): string {
  return (
    "Your last reply came through empty on my side. Please send it again: " +
    (useTools
      ? `${TOOL_TAG} block(s) if you need me to run something, otherwise a short message saying where things stand.`
      : "a short answer is fine.")
  );
}

function section(title: string, body: string): string {
  return `## ${title}\n\n${body}`;
}

/** The action catalog at the most detailed level that fits the budget. */
export function renderCatalog(tools: ToolDef[], maxDesc: number, budget: number): string {
  const levels = [
    { desc: maxDesc, param: 200 },
    { desc: Math.min(maxDesc, 250), param: 80 },
    { desc: Math.min(maxDesc, 120), param: 0 },
  ];
  let catalog = "";
  for (const l of levels) {
    catalog = tools.map((t) => renderTool(t, l.desc, l.param)).join("\n\n");
    if (catalog.length <= budget) break;
  }
  return catalog;
}

function renderProtocol(tools: ToolDef[], choice: ToolChoice, o: Required<PromptOptions>): string {
  const catalog = renderCatalog(tools, o.maxToolDescription, o.maxToolCatalog);
  const how = [
    `When you'd like me to run one of the actions listed below, include a code block labelled \`${TOOL_TAG}\` ` +
      "containing one JSON object, like this:",
    "",
    `${FENCE}${TOOL_TAG}`,
    `{"name": "<action name>", "arguments": {<the action's parameters>}}`,
    FENCE,
    "",
    `- A short note before the blocks is welcome, and you can include several ${TOOL_TAG} blocks, but I may run ` +
      "them all at the same time. Only group actions that don't depend on each other. When one needs another's " +
      "result (reading a file another action writes, using an id it returns), send it in your next message, after my reply.",
    "- Please end your message after the last block and wait for me: I'll reply with the results. " +
      "Don't guess what the results will be.",
    "- Keep the JSON valid: double quotes, and \\n for line breaks inside strings.",
    `- When the work is finished, or you have a question for me, just reply normally without a ${TOOL_TAG} block.`,
    "- The files are on my computer, so please use these actions rather than web search or creating documents.",
    "- To save space, long text in your earlier actions is shortened in our history. Those actions ran with " +
      "the full text; always send complete content in new actions, and read a file again if you need its contents.",
  ];
  return (
    section("How to ask me to run something", how.join("\n")) +
    "\n\n" +
    section("Actions I can run", catalog) +
    choiceLine(choice)
  );
}

function choiceLine(choice: ToolChoice): string {
  if (choice === "required") return `\n\nThis time, please respond with at least one ${TOOL_TAG} block.`;
  if (typeof choice === "object") return `\n\nThis time, please respond with a ${TOOL_TAG} block for \`${choice.name}\`.`;
  return "";
}

/** Compact, signature-style rendering of a tool. */
export function renderTool(t: ToolDef, maxDesc: number, maxParamDesc = 200): string {
  const lines = [`### ${t.name}`];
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
      const pd = p.description && maxParamDesc > 0 ? ` — ${clip(oneLine(p.description), maxParamDesc)}` : "";
      const type = maxParamDesc > 0 ? typeOf(p) : clip(typeOf(p), 80);
      lines.push(`- ${n}${required.has(n) ? "" : "?"}: ${type}${pd}`);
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

/** Harnesses often send several user messages in a row (request + context notices): merge them. */
export function mergeUserRuns(messages: Message[]): Message[] {
  const out: Message[] = [];
  for (const m of messages) {
    const prev = out.at(-1);
    if (m.role === "user" && prev?.role === "user") {
      const attachments = [...(prev.attachments ?? []), ...(m.attachments ?? [])];
      out[out.length - 1] = {
        role: "user",
        content: [prev.content, m.content].filter(Boolean).join("\n\n"),
        ...(attachments.length ? { attachments } : {}),
      };
    } else out.push(m);
  }
  return out;
}

function renderTranscript(all: Message[], o: Required<PromptOptions>, budget: number, attached: AttachedSet): string {
  const messages = mergeUserRuns(all);
  const recentFrom = Math.max(0, messages.length - o.recentTurns);
  const rendered = messages.map((m, i) =>
    i >= recentFrom
      ? renderMessage(m, o.maxToolResult, o.maxCallArg, attached)
      : renderMessage(m, o.maxOldToolResult, o.maxOldCallArg, attached),
  );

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

/**
 * Names of the files uploaded with this Copilot message. Files of earlier turns that are not
 * re-sent are named as no longer attached, so Copilot doesn't look for them. `undefined` = all.
 */
export type AttachedSet = ReadonlySet<string> | undefined;

function fileNotes(m: Message, attached: AttachedSet): string {
  if (m.role === "assistant" || !m.attachments?.length) return "";
  return m.attachments
    .map((a) =>
      !attached || attached.has(a.name)
        ? `\n[Attached file: ${a.name}, please look at it]`
        : `\n[File ${a.name} was shared earlier and is no longer attached]`,
    )
    .join("");
}

function renderMessage(m: Message, maxResult: number, maxArg: number, attached?: AttachedSet): string {
  switch (m.role) {
    case "user":
      return `[ME]\n${m.content}${fileNotes(m, attached)}`.trimEnd();
    case "assistant": {
      const parts = [`[YOU]`];
      if (m.content.trim()) parts.push(m.content.trim());
      for (const c of m.toolCalls ?? []) parts.push(renderCall({ ...c, arguments: shortenArgs(c.arguments, maxArg) }));
      return parts.join("\n");
    }
    case "tool": {
      const what = `${m.toolName ?? "action"}, id ${m.toolCallId}${m.isError ? ", failed" : ""}`;
      return `[RESULT of ${what}]\n${clipMiddle(m.content, maxResult)}${fileNotes(m, attached)}\n[END RESULT]`;
    }
  }
}

/**
 * Long string arguments of past calls (file contents, edit text) are already applied on disk;
 * repeating them every turn would quickly exhaust the prompt budget. Keep a head and a size note.
 */
export function shortenArgs<T>(value: T, max: number): T {
  if (typeof value === "string") {
    if (value.length <= max) return value;
    const head = value.slice(0, Math.max(0, max - 60)).trimEnd();
    return `${head}… [${(value.length - head.length).toLocaleString("en-US")} more chars, shortened in history]` as T;
  }
  if (Array.isArray(value)) return value.map((v) => shortenArgs(v, max)) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shortenArgs(v, max)])) as T;
  }
  return value;
}

export function renderCall(c: ToolCall): string {
  return `${FENCE}${TOOL_TAG}\n${JSON.stringify({ name: c.name, arguments: c.arguments })}\n${FENCE}`;
}

function renderTail(messages: Message[], useTools: boolean, choice: ToolChoice): string {
  const request = latestRequest(messages);
  const quoted = request
    ? `My current request, quoted from above:\n\n${request.replace(/^/gm, "> ")}\n\n`
    : "";
  const ask = useTools
    ? "Please continue working on it (context notes I pasted alongside it are just background). " +
      `If you need me to run something, use ${TOOL_TAG} blocks and stop there; otherwise just answer.` +
      (choice === "required" || typeof choice === "object" ? " This time an action is needed." : "")
    : "Please continue working on it.";
  return section("Your turn", quoted + ask);
}

const REMINDER = /<system-reminder>[\s\S]*?<\/system-reminder>/g;

/**
 * The user's latest actual request: the first non-empty user message of the most recent run of
 * user messages. Harnesses append context notices (environment, reminders) after the request,
 * which would otherwise look like the "latest message" to Copilot.
 */
export function latestRequest(messages: Message[], max = 2_000): string | null {
  let end = messages.length - 1;
  while (end >= 0 && messages[end]!.role !== "user") end--;
  if (end < 0) return null;
  let start = end;
  while (start > 0 && messages[start - 1]!.role === "user") start--;
  for (let i = start; i <= end; i++) {
    const text = messages[i]!.content.replace(REMINDER, "").trim();
    if (text) return clip(text, max);
  }
  return null;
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
