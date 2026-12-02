#!/usr/bin/env bun
/**
 * Summarise VS Code agent activity for cortana debugging.
 *
 *   bun agentlogs.ts list [n]               recent Copilot CLI sessions (VS Code Agents window)
 *   bun agentlogs.ts show [id|latest] [--full] [--since HH:MM]
 *                                           timeline of one session, with problems flagged
 *   bun agentlogs.ts chatlog [n]            last requests in VS Code's Copilot Chat log (ccreq lines)
 *   bun agentlogs.ts config                 agent-host settings that shape the agent (shell, BYOK, approvals)
 *
 * Output is truncated per field; pass --full for whole messages. Never paste tokens or cookies
 * that appear in tool output into chat or commits.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const COPILOT = process.env.COPILOT_HOME ?? join(homedir(), ".copilot");
const STATE = join(COPILOT, "session-state");
const APPDATA = process.env.APPDATA ?? join(homedir(), process.platform === "darwin" ? "Library/Application Support" : ".config");
const CODE = join(APPDATA, "Code");

const args = process.argv.slice(2);
const full = args.includes("--full");
const sinceIdx = args.indexOf("--since");
const since = sinceIdx >= 0 ? args[sinceIdx + 1] : undefined;
const pos = args.filter((a, i) => !a.startsWith("--") && (sinceIdx < 0 || i !== sinceIdx + 1));
const [cmd = "list", arg] = pos;

const clip = (s: unknown, n: number) => {
  const t = (typeof s === "string" ? s : JSON.stringify(s) ?? "").replace(/\r/g, "");
  return full || t.length <= n ? t : t.slice(0, n) + `… [+${t.length - n}]`;
};
const one = (s: unknown, n: number) => clip(s, n).replace(/\s*\n\s*/g, " ⏎ ");
const time = (ts?: string) => (ts ?? "").slice(11, 19);

interface Ev {
  type: string;
  timestamp?: string;
  data?: any;
}

function sessions() {
  if (!existsSync(STATE)) return [];
  return readdirSync(STATE)
    .map((id) => ({ id, file: join(STATE, id, "events.jsonl") }))
    .filter((s) => existsSync(s.file))
    .map((s) => ({ ...s, mtime: statSync(s.file).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
}

function events(file: string): Ev[] {
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .flatMap((l) => {
      try {
        return [JSON.parse(l) as Ev];
      } catch {
        return [];
      }
    });
}

function list(n: number) {
  for (const s of sessions().slice(0, n)) {
    const evs = events(s.file);
    const model = evs.findLast((e) => e.type === "session.model_change")?.data?.newModel ?? "?";
    const first = evs.find((e) => e.type === "user.message")?.data?.content ?? "";
    const busy = existsSync(join(STATE, s.id)) && readdirSync(join(STATE, s.id)).some((f) => f.startsWith("inuse."));
    console.log(
      `${new Date(s.mtime).toISOString().slice(0, 19).replace("T", " ")}  ${s.id}  ${busy ? "[open] " : ""}${model}\n    ${one(first, 140)}`,
    );
  }
}

function show(idArg?: string) {
  const all = sessions();
  const s = !idArg || idArg === "latest" ? all[0] : all.find((x) => x.id.startsWith(idArg));
  if (!s) return console.error(`no session ${idArg ?? ""} under ${STATE}`);
  console.log(`session ${s.id}\n${s.file}\n`);
  const problems: string[] = [];
  const shells = new Map<string, string>(); // shellId -> state
  let lastUser = "";

  for (const e of events(s.file)) {
    const t = time(e.timestamp);
    if (since && t < since) continue;
    const d = e.data ?? {};
    switch (e.type) {
      case "session.start":
      case "session.resume":
        console.log(`${t} ── ${e.type} ${d.context?.cwd ? `cwd=${d.context.cwd}` : ""}`);
        break;
      case "session.model_change":
        console.log(`${t} ── model ${d.newModel}`);
        break;
      case "session.mode_changed":
        console.log(`${t} ── mode ${d.newMode}`);
        break;
      case "user.message":
        lastUser = t;
        console.log(`${t} USER${d.delivery ? ` (${d.delivery})` : ""}: ${one(d.content, 300)}`);
        break;
      case "system.notification":
        console.log(`${t} NOTIFY: ${one(d.content, 200)}`);
        break;
      case "assistant.message": {
        const calls = (d.toolRequests ?? []) as { name: string; arguments?: unknown }[];
        const empty = !String(d.content ?? "").trim() && calls.length === 0;
        if (empty) problems.push(`${t} empty assistant message (agent stops silently) — check cortana debug reply`);
        console.log(`${t} AGENT${empty ? " ⚠ EMPTY" : ""}: ${one(d.content, 400)}`);
        for (const c of calls) console.log(`         → ${c.name} ${one(c.arguments, 300)}`);
        break;
      }
      case "tool.execution_complete": {
        const content = d.result?.content ?? d.error ?? "";
        const exit = d.shellExecution?.exitCode;
        const bad = d.success === false || (exit !== undefined && exit !== 0);
        if (bad) problems.push(`${t} tool ${d.toolCallId?.slice(0, 12)} failed${exit !== undefined ? ` (exit ${exit})` : ""}: ${one(content, 160)}`);
        const sid = d.result?.structuredContent?.shellId;
        if (sid !== undefined) shells.set(String(sid), /completed|exit code/.test(content) ? "completed" : "running");
        const m = /shellId:? (\d+)[^>]*(completed|still running|moved to background)/.exec(content);
        if (m) shells.set(m[1]!, m[2] === "completed" ? "completed" : "running");
        console.log(`         ${bad ? "✗" : "✓"} ${one(content, 300)}`);
        break;
      }
      case "permission.completed":
        if (d.result?.kind !== "approved") problems.push(`${t} permission ${d.result?.kind}`);
        break;
      case "session.error":
      case "assistant.error":
        problems.push(`${t} ${e.type}: ${one(d, 200)}`);
        console.log(`${t} ERROR ${one(d, 400)}`);
        break;
      case "assistant.turn_end":
      case "hook.start":
      case "hook.end":
      case "assistant.turn_start":
      case "permission.requested":
      case "tool.execution_start":
      case "session.usage_record":
        break;
      default:
        if (/error|abort|cancel/i.test(e.type)) {
          problems.push(`${t} ${e.type}`);
          console.log(`${t} ${e.type} ${one(d, 200)}`);
        }
    }
  }

  const running = [...shells].filter(([, st]) => st === "running").map(([id]) => id);
  if (running.length)
    problems.push(
      `background shell(s) ${running.join(", ")} may still be running: Copilot CLI only wakes the agent when a ` +
        `background shell exits, not on new output`,
    );
  console.log(`\n── problems ──\n${problems.length ? problems.join("\n") : "none flagged"}`);
  if (lastUser) console.log(`last user message at ${lastUser}`);
  shellNotice();
}

function latestCodeLogDir(): string | undefined {
  const logs = join(CODE, "logs");
  if (!existsSync(logs)) return;
  const dirs = readdirSync(logs).sort();
  return dirs.length ? join(logs, dirs.at(-1)!) : undefined;
}

function chatlog(n: number) {
  const dir = latestCodeLogDir();
  if (!dir) return console.error(`no VS Code logs under ${CODE}`);
  const files: string[] = [];
  for (const w of readdirSync(dir).filter((x) => x.startsWith("window"))) {
    const f = join(dir, w, "exthost", "GitHub.copilot-chat", "GitHub Copilot Chat.log");
    if (existsSync(f)) files.push(f);
  }
  for (const f of files) {
    console.log(f);
    const lines = readFileSync(f, "utf8").split("\n").filter((l) => /ccreq:|\[error\]|BYOK|finish reason|cancel/i.test(l));
    for (const l of lines.slice(-n)) console.log("  " + l.slice(0, 220));
  }
  console.log(
    "\nccreq lines show model, status and duration. Overlapping start times (end − duration) mean parallel requests," +
      " which cortana queues on its single Copilot tab.",
  );
}

const HOST_CONFIG = join(CODE, "User", "globalStorage", "agent-host-config.json");

function hostConfig(): Record<string, unknown> | undefined {
  if (!existsSync(HOST_CONFIG)) return;
  try {
    return JSON.parse(readFileSync(HOST_CONFIG, "utf8"));
  } catch {
    return;
  }
}

/** Git Bash locations to suggest instead of PowerShell. */
function gitBash(): string | undefined {
  const roots = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, "Programs")];
  return roots.filter(Boolean).map((r) => join(r!, "Git", "bin", "bash.exe")).find(existsSync);
}

/** Brief notice when the Agents window runs commands in PowerShell. */
function shellNotice() {
  const shell = String(hostConfig()?.defaultShell ?? "");
  if (!/pwsh|powershell/i.test(shell)) return;
  const bash = gitBash();
  console.log(
    `\nℹ notice: agent default shell is PowerShell (${shell}), so the agent gets powershell tools, not bash.` +
      (bash
        ? `\n  Offer the user to switch "defaultShell" in ${HOST_CONFIG} to ${bash} (then restart the Agents window).`
        : `\n  Git Bash not found; offer the user to install Git for Windows or set "defaultShell" to another bash.`),
  );
}

function config() {
  const cfg = hostConfig();
  if (!cfg) return console.error(`missing or unreadable ${HOST_CONFIG}`);
  const keep = /shell|byok|terminal|utility|globalAutoApprove/i;
  for (const [k, v] of Object.entries(cfg)) if (keep.test(k)) console.log(`${k}: ${JSON.stringify(v)}`);
  console.log(`\n(${HOST_CONFIG})`);
  shellNotice();
}

switch (cmd) {
  case "list":
    list(Number(arg) || 8);
    break;
  case "show":
    show(arg);
    break;
  case "chatlog":
    chatlog(Number(arg) || 30);
    break;
  case "config":
    config();
    break;
  default:
    console.error("usage: agentlogs.ts list [n] | show [id|latest] [--full] [--since HH:MM] | chatlog [n] | config");
    process.exit(1);
}
