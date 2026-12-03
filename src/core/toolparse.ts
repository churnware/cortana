import { FENCE, TOOL_TAG } from "./prompt.ts";
import type { ToolCall, ToolDef } from "./types.ts";

export interface ParseResult {
  /** Assistant prose (everything before the first tool call). */
  text: string;
  calls: ToolCall[];
  errors: string[];
}

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
export function newId(prefix: string): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  let s = "";
  for (const b of bytes) s += ALPHABET[b % ALPHABET.length];
  return `${prefix}${s}`;
}

/** Start of a fenced block that may hold a tool call: ```tool_call, ```tool, ```json (or no tag). */
const FENCE_RE = /```[ \t]*(tool_call|tool|json|jsonc)?[ \t]*\r?\n?/g;

/**
 * Copilot heads a code block in a language it can't highlight with the language it fell back to and
 * a notice, and both land in the reply text (seen Dec 2026):
 *   Plain Text
 *   tool_call isn’t fully supported. Syntax highlighting is based on Plain Text.
 * Group 1 is the label line above the notice, group 2 the language the notice names.
 */
const HIGHLIGHT_NOTICE =
  /(^|\n)(?:[ \t]*([^\n]{1,40}?)[ \t]*\n)?[ \t]*[^\s\n]{1,40} isn['’]t fully supported\. Syntax highlighting is based on ([^\n]{1,40}?)\.[ \t]*(?=\n|$)/g;

/** Remove Copilot's highlighting notices, and the label line above each when it names the same language. */
export function stripHighlightNotices(text: string): string {
  return text.replace(HIGHLIGHT_NOTICE, (_all, lead: string, label: string | undefined, lang: string) =>
    label && label.toLowerCase() !== lang.toLowerCase() ? `${lead}${label}` : "",
  );
}

export function parseReply(raw: string, tools: ToolDef[], idPrefix = "call_"): ParseResult {
  const reply = stripHighlightNotices(raw.replace(/\r\n/g, "\n"));
  if (tools.length === 0) return { text: reply.trim(), calls: [], errors: [] };

  const byName = new Map(tools.map((t) => [t.name.toLowerCase(), t]));
  const calls: ToolCall[] = [];
  const errors: string[] = [];
  let firstCallAt = -1;

  FENCE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = FENCE_RE.exec(reply))) {
    const tag = m[1] ?? "";
    const explicit = tag === "tool_call" || tag === "tool";
    const start = m.index + m[0].length;
    const objStart = skipWs(reply, start);
    if (reply[objStart] !== "{") {
      if (explicit) errors.push(`${TOOL_TAG} block does not start with a JSON object`);
      skipFence(reply, start);
      continue;
    }
    const end = matchBrace(reply, objStart);
    if (end < 0) {
      if (explicit) {
        errors.push(`${TOOL_TAG} block has unbalanced braces (truncated JSON?)`);
        firstCallAt = firstCallAt < 0 ? m.index : firstCallAt;
      }
      break;
    }
    const json = reply.slice(objStart, end + 1);
    const parsed = parseLoose(json);
    const after = reply.indexOf(FENCE, end + 1);
    FENCE_RE.lastIndex = after < 0 ? end + 1 : after + FENCE.length;

    if (!parsed.ok) {
      if (explicit) {
        errors.push(`invalid JSON in ${TOOL_TAG} block: ${parsed.error}`);
        firstCallAt = firstCallAt < 0 ? m.index : firstCallAt;
      }
      continue;
    }
    const call = toCall(parsed.value);
    if (!call) {
      if (explicit) {
        errors.push(`${TOOL_TAG} JSON must look like {"name": ..., "arguments": {...}}`);
        firstCallAt = firstCallAt < 0 ? m.index : firstCallAt;
      }
      continue;
    }
    const def = byName.get(call.name.toLowerCase());
    if (!def) {
      // A ```json block that merely resembles a call is treated as prose.
      if (explicit) {
        errors.push(`unknown tool "${call.name}" (available: ${tools.map((t) => t.name).join(", ")})`);
        firstCallAt = firstCallAt < 0 ? m.index : firstCallAt;
      }
      continue;
    }
    firstCallAt = firstCallAt < 0 ? m.index : firstCallAt;
    calls.push({ id: newId(idPrefix), name: def.name, arguments: call.arguments });
  }

  // Copilot's "Copy" output drops code fences, leaving bare JSON. Accept unfenced objects that
  // start a line and name a known tool with an arguments object.
  if (calls.length === 0 && errors.length === 0) {
    const BARE = /^[ \t]*\{/gm;
    while ((m = BARE.exec(reply))) {
      const objStart = m.index + m[0].length - 1;
      const end = matchBrace(reply, objStart);
      const known = bareCallHead(reply, objStart, byName);
      if (end < 0) {
        // An unfenced call that never closes (seen Dec 2026: a 29k-char bash heredoc whose last
        // brace was lost) used to pass through as prose and end the agent's turn. Ask for it again
        // instead of guessing the missing braces: the body may be damaged too.
        if (known) {
          errors.push(`${known} call was sent without a ${TOOL_TAG} block and its JSON is unbalanced (truncated?)`);
          firstCallAt = firstCallAt < 0 ? lineStart(reply, objStart) : firstCallAt;
        }
        break;
      }
      BARE.lastIndex = end + 1;
      const parsed = parseLoose(reply.slice(objStart, end + 1));
      if (!parsed.ok && known) {
        errors.push(`${known} call was sent without a ${TOOL_TAG} block and has invalid JSON: ${parsed.error}`);
        firstCallAt = firstCallAt < 0 ? lineStart(reply, objStart) : firstCallAt;
        continue;
      }
      const call = parsed.ok ? toCall(parsed.value) : null;
      const def = call && byName.get(call.name.toLowerCase());
      if (!call || !def || !/"(arguments|args|input|parameters)"\s*:/.test(reply.slice(objStart, end + 1))) continue;
      firstCallAt = firstCallAt < 0 ? lineStart(reply, objStart) : firstCallAt;
      calls.push({ id: newId(idPrefix), name: def.name, arguments: call.arguments });
    }
  }

  const text = firstCallAt < 0 ? reply.trim() : stripLabel(reply.slice(0, firstCallAt).trim());
  return { text, calls, errors };

  function skipFence(s: string, from: number) {
    const close = s.indexOf(FENCE, from);
    FENCE_RE.lastIndex = close < 0 ? s.length : close + FENCE.length;
  }
}

/**
 * The tool an unfenced object at s[start] opens a call to, judged from its head alone
 * (`{"name": "bash", "arguments": {`), so that broken JSON can still be recognised; null otherwise.
 */
function bareCallHead(s: string, start: number, byName: Map<string, ToolDef>): string | null {
  const head = /^\{\s*["“”](?:name|tool|tool_name)["“”]\s*:\s*["“”]([^"“”\n]{1,80})["“”]\s*,\s*["“”](?:arguments|args|input|parameters)["“”]\s*:/.exec(
    s.slice(start, start + 200),
  );
  return (head && byName.get(head[1]!.toLowerCase())?.name) ?? null;
}

function lineStart(s: string, i: number): number {
  return s.lastIndexOf("\n", i - 1) + 1;
}

/** Drop a dangling fence label ("tool_call", "Plain Text") left at the end of the prose. */
function stripLabel(text: string): string {
  return text.replace(/(?:^|\n)(?:```)?[ \t]*(?:tool_call|tool|json|plain ?text)[ \t]*$/i, "").trimEnd();
}

function toCall(v: unknown): { name: string; arguments: Record<string, unknown> } | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const name = o.name ?? o.tool ?? o.tool_name;
  if (typeof name !== "string" || !name) return null;
  let args: unknown = o.arguments ?? o.args ?? o.input ?? o.parameters ?? {};
  if (typeof args === "string") {
    const p = parseLoose(args);
    args = p.ok ? p.value : { input: args };
  }
  if (!args || typeof args !== "object" || Array.isArray(args)) return null;
  return { name, arguments: args as Record<string, unknown> };
}

function skipWs(s: string, i: number): number {
  while (i < s.length && /\s/.test(s[i]!)) i++;
  return i;
}

/** Index of the brace matching s[start] === "{", honoring JSON strings; -1 if unbalanced. */
export function matchBrace(s: string, start: number): number {
  let depth = 0;
  let inStr: string | null = null;
  for (let i = start; i < s.length; i++) {
    const c = s[i]!;
    if (inStr) {
      if (c === "\\") i++;
      else if (c === inStr) inStr = null;
      continue;
    }
    if (c === '"' || c === "“" || c === "”") inStr = c === '"' ? '"' : "”";
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return i;
  }
  return -1;
}

type Loose = { ok: true; value: unknown } | { ok: false; error: string };

/** JSON.parse, then progressively more aggressive repairs of common chat-UI mangling. */
export function parseLoose(text: string): Loose {
  const attempts = [
    (s: string) => s,
    (s: string) => s.replace(/[“”]/g, '"').replace(/[‘’]/g, "'"),
    fixInvalidEscapes,
    escapeRawNewlinesInStrings,
    (s: string) => s.replace(/,\s*([}\]])/g, "$1"),
  ];
  let s = text;
  let firstErr = "";
  for (const fix of attempts) {
    s = fix(s);
    try {
      return { ok: true, value: JSON.parse(s) };
    } catch (e) {
      firstErr ||= (e as Error).message;
    }
  }
  return { ok: false, error: firstErr };
}

/** Markdown renderers love `\_`, `\*`, `\#`: drop backslashes that are not valid JSON escapes. */
function fixInvalidEscapes(s: string): string {
  return s.replace(/\\(.)/gs, (all, c: string) => ('"\\/bfnrtu'.includes(c) ? all : c));
}

/** Literal newlines/tabs inside JSON strings → escaped. */
function escapeRawNewlinesInStrings(s: string): string {
  let out = "";
  let inStr = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (inStr) {
      if (c === "\\") {
        out += c + (s[i + 1] ?? "");
        i++;
        continue;
      }
      if (c === '"') inStr = false;
      else if (c === "\n") {
        out += "\\n";
        continue;
      } else if (c === "\r") continue;
      else if (c === "\t") {
        out += "\\t";
        continue;
      }
    } else if (c === '"') inStr = true;
    out += c;
  }
  return out;
}
