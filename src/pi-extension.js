// cortana's pi extension, copied here by `cortana launch pi` / `cortana install pi`; edits are overwritten.
//
// - Registers the cortana provider handed over in CORTANA_PI_PROVIDER (pi reads no provider config
//   from the environment).
// - Adds background jobs: pi's bash tool waits for a command to finish and never sees what a
//   backgrounded one (`cmd &`, nohup) prints later, so nothing wakes the agent for a listener's or
//   watcher's output. background_start runs a command and sends its output to the agent as messages
//   that start a turn.
import { spawn } from "node:child_process";

const KIND = "cortana-background";
/** Quiet time before buffered output is delivered, so a burst of lines arrives as one message. */
const DEBOUNCE_MS = 1_000;
/** Most of a job's output one message carries; older lines are dropped with a note. */
const MAX_LINES = 60;
const MAX_CHARS = 8_000;
const TAIL_LINES = 20;

const text = (t) => ({ content: [{ type: "text", text: t }], details: undefined });

/** pi's own shell resolution (Git Bash on Windows), so jobs run where the bash tool runs. */
async function shellTools() {
  try {
    const pi = await import("@earendil-works/pi-coding-agent");
    if (typeof pi.getShellConfig === "function") {
      return {
        config: pi.getShellConfig(),
        env: typeof pi.getShellEnv === "function" ? pi.getShellEnv() : process.env,
        killTree: typeof pi.killProcessTree === "function" ? pi.killProcessTree : null,
      };
    }
  } catch {}
  const config = process.platform === "win32" ? { shell: "bash", args: ["-c"] } : { shell: "/bin/sh", args: ["-c"] };
  return { config, env: process.env, killTree: null };
}

/** Keep the last lines that fit, and say how many were left out. */
export function clip(lines) {
  let kept = lines.slice(-MAX_LINES);
  while (kept.length > 1 && kept.join("\n").length > MAX_CHARS) kept = kept.slice(1);
  const dropped = lines.length - kept.length;
  return (dropped ? `[${dropped} earlier line(s) left out]\n` : "") + kept.join("\n");
}

export default function (pi) {
  const provider = process.env.CORTANA_PI_PROVIDER;
  if (provider) pi.registerProvider("cortana", JSON.parse(provider));

  /** id -> { id, command, child, wake, pending, tail, timer, exited, code } */
  const jobs = new Map();
  let nextId = 1;
  let tools;

  const deliver = (content) =>
    pi.sendMessage({ customType: KIND, content, display: true }, { triggerTurn: true, deliverAs: "followUp" });

  const flush = (job) => {
    clearTimeout(job.timer);
    job.timer = undefined;
    if (!job.pending.length) return;
    const lines = job.pending;
    job.pending = [];
    deliver(`[background job ${job.id}: \`${job.command}\`]\n${clip(lines)}`);
  };

  const onLine = (job, line) => {
    job.tail.push(line);
    if (job.tail.length > TAIL_LINES) job.tail.shift();
    if (job.wake !== "output") return;
    job.pending.push(line);
    clearTimeout(job.timer);
    job.timer = setTimeout(() => flush(job), DEBOUNCE_MS);
  };

  const read = (job, stream) => {
    let rest = "";
    stream.setEncoding("utf8");
    stream.on("data", (chunk) => {
      const parts = (rest + chunk).split(/\r?\n/);
      rest = parts.pop();
      for (const p of parts) if (p.trim()) onLine(job, p);
    });
    stream.on("end", () => {
      if (rest.trim()) onLine(job, rest);
      rest = "";
    });
  };

  const stop = (job) => {
    if (job.exited || !job.child.pid) return;
    job.stopped = true;
    try {
      if (tools?.killTree) tools.killTree(job.child.pid);
      else if (process.platform === "win32") spawn("taskkill", ["/pid", String(job.child.pid), "/T", "/F"], { windowsHide: true });
      else process.kill(-job.child.pid, "SIGTERM");
    } catch {
      job.child.kill();
    }
  };

  pi.registerTool({
    name: "background_start",
    label: "Background",
    description:
      "Run a shell command in the background (same shell as bash) and keep working. Its output arrives later as " +
      'messages that wake you: each burst of output lines with wake "output" (the default), or once when it exits ' +
      'with wake "exit". Returns the job id at once.',
    promptSnippet: "Run a long-lived command (listener, watcher, server) whose later output you must react to",
    promptGuidelines: [
      "Use background_start, not bash with `&` or nohup, for a command that keeps running and whose output you need " +
        "to react to (chat listeners, watchers, dev servers): bash never delivers a backgrounded command's later output, " +
        "so nothing would wake you.",
      "Stop jobs you no longer need with background_stop; background_list shows them.",
    ],
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", description: "Shell command to run" },
        wake: {
          type: "string",
          enum: ["output", "exit"],
          description: '"output" (default): wake on each burst of output. "exit": wake once when the command ends.',
        },
      },
      required: ["command"],
    },
    async execute(_id, params, _signal, _onUpdate, ctx) {
      tools ??= await shellTools();
      const { config, env } = tools;
      const stdin = config.commandTransport === "stdin";
      const child = spawn(config.shell, stdin ? config.args : [...config.args, params.command], {
        cwd: ctx?.cwd ?? process.cwd(),
        env,
        stdio: [stdin ? "pipe" : "ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
        windowsHide: true,
      });
      if (stdin) child.stdin.end(params.command);
      const job = {
        id: nextId++,
        command: params.command,
        child,
        wake: params.wake === "exit" ? "exit" : "output",
        pending: [],
        tail: [],
        exited: false,
      };
      jobs.set(job.id, job);
      read(job, child.stdout);
      read(job, child.stderr);
      const started = await new Promise((resolve) => {
        child.once("spawn", () => resolve(null));
        child.once("error", (e) => resolve(e));
      });
      if (started) {
        jobs.delete(job.id);
        throw new Error(`Could not start \`${params.command}\`: ${started.message}`);
      }
      child.once("close", (code, sig) => {
        job.exited = true;
        job.code = code ?? sig;
        flush(job);
        if (job.stopped) return;
        const tail = job.wake === "exit" && job.tail.length ? `\nLast output:\n${clip(job.tail)}` : "";
        deliver(`[background job ${job.id} exited with ${code ?? sig}: \`${job.command}\`]${tail}`);
      });
      return text(
        `Started background job ${job.id} (pid ${child.pid}). ` +
          (job.wake === "output" ? "Its output will arrive as messages." : "A message will arrive when it exits.") +
          " You can end your turn; you'll be woken.",
      );
    },
  });

  pi.registerTool({
    name: "background_stop",
    label: "Stop background job",
    description: "Stop a job started with background_start (and the processes it started).",
    parameters: {
      type: "object",
      properties: { id: { type: "number", description: "Job id from background_start" } },
      required: ["id"],
    },
    async execute(_id, params) {
      const job = jobs.get(Number(params.id));
      if (!job) throw new Error(`No background job ${params.id}. background_list shows the jobs.`);
      if (job.exited) return text(`Background job ${job.id} had already exited (${job.code}).`);
      stop(job);
      clearTimeout(job.timer);
      return text(`Stopped background job ${job.id}.`);
    },
  });

  pi.registerTool({
    name: "background_list",
    label: "Background jobs",
    description: "List jobs started with background_start, with their state and last output.",
    parameters: { type: "object", properties: {} },
    async execute() {
      if (!jobs.size) return text("No background jobs.");
      const rows = [...jobs.values()].map((j) => {
        const state = j.exited ? `exited (${j.code})` : `running, pid ${j.child.pid}`;
        const last = j.tail.at(-1);
        return `${j.id}. \`${j.command}\` - ${state}${last ? `\n   last: ${last.slice(0, 200)}` : ""}`;
      });
      return text(rows.join("\n"));
    },
  });

  pi.on("session_shutdown", () => {
    for (const job of jobs.values()) {
      clearTimeout(job.timer);
      stop(job);
    }
    jobs.clear();
  });
}
