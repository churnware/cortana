import { spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOME } from "./browser/context.ts";
import { paint, say } from "./ui.ts";

export interface Gateway {
  host: string;
  port: number;
  apiKey?: string;
  /** cortana flags forwarded to a background `serve` */
  serveArgs: string[];
}

/** A model id the gateway lists at /v1/models, with its display name. */
interface Model {
  id: string;
  name: string;
}

interface Client {
  bin: string;
  about: string;
  env: (base: string, key: string, models: Model[]) => Record<string, string>;
  /** rewrite the user's args before running the client */
  args?: (bin: string, args: string[]) => string[];
}

export const CLIENTS: Record<string, Client> = {
  claude: {
    bin: "claude",
    about: "Claude Code, via the Anthropic API",
    // Claude Code's /model aliases map onto Copilot's modes where offered: Opus → Think deeper,
    // Haiku (also used for background chores) → Quick response. Any id from /v1/models works too.
    env: (base, key, models) => {
      const has = (id: string) => (models.some((m) => m.id === id) ? id : "cortana");
      return {
        ANTHROPIC_BASE_URL: base,
        ANTHROPIC_AUTH_TOKEN: key,
        ANTHROPIC_MODEL: "cortana",
        ANTHROPIC_DEFAULT_SONNET_MODEL: "cortana",
        ANTHROPIC_DEFAULT_OPUS_MODEL: has("think-deeper"),
        ANTHROPIC_DEFAULT_HAIKU_MODEL: has("quick-response"),
        ANTHROPIC_SMALL_FAST_MODEL: has("quick-response"),
      };
    },
  },
  opencode: {
    bin: "opencode",
    about: "OpenCode, via the OpenAI API",
    // Every model Copilot offers shows up in OpenCode's model picker under the cortana provider.
    env: (base, key, models) => ({
      OPENCODE_CONFIG_CONTENT: JSON.stringify({
        provider: {
          cortana: {
            npm: "@ai-sdk/openai-compatible",
            name: "cortana",
            options: { baseURL: `${base}/v1`, apiKey: key },
            models: Object.fromEntries(
              (models.length ? models : [{ id: "cortana", name: "Copilot" }]).map((m) => [m.id, { name: m.name, tool_call: true }]),
            ),
          },
        },
        model: "cortana/cortana",
      }),
    }),
    // OpenCode 2 runs a shared background service that never sees our environment; a private
    // server does. `--standalone` is per subcommand (and absent before v2), so ask that command.
    args: (bin, args) => {
      const sub = args[0] && !args[0].startsWith("-") ? args.slice(0, 1) : [];
      const help = Bun.spawnSync([bin, ...sub, "--help"], { stdout: "pipe", stderr: "pipe" }).stdout.toString();
      return help.includes("--standalone") ? [...sub, "--standalone", ...args.slice(sub.length)] : args;
    },
  },
};

const PID_FILE = join(HOME, "serve.pid");
const LOG_FILE = join(HOME, "serve.log");
const READY_TIMEOUT = 120_000;

const baseUrl = (g: Gateway) => `http://${g.host === "0.0.0.0" ? "127.0.0.1" : g.host}:${g.port}`;

/** "up" = cortana answers; "busy" = something else holds the port; "down" = nothing listening. */
async function probe(g: Gateway): Promise<"up" | "busy" | "down"> {
  try {
    const r = await fetch(`${baseUrl(g)}/health`, { signal: AbortSignal.timeout(2_000) });
    const body = (await r.json().catch(() => ({}))) as { name?: string };
    return body.name === "cortana" ? "up" : "busy";
  } catch {
    return "down";
  }
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const logTail = (n = 8) =>
  existsSync(LOG_FILE)
    ? readFileSync(LOG_FILE, "utf8").replace(/\x1b\[[0-9;]*m/g, "").trimEnd().split(/\r?\n/).slice(-n)
    : [];

/** Make sure a gateway is listening, starting `cortana serve` in the background if needed. */
export async function ensureGateway(g: Gateway): Promise<void> {
  const state = await probe(g);
  if (state === "up") return say.ok(`Gateway already running at ${paint.cyan(baseUrl(g))}`);
  if (state === "busy") throw new Error(`Port ${g.port} is in use by something other than cortana. Pick another with --port.`);

  mkdirSync(HOME, { recursive: true });
  const log = openSync(LOG_FILE, "w");
  const child = spawn(process.execPath, [Bun.main, "serve", ...g.serveArgs], {
    detached: true,
    windowsHide: true,
    stdio: ["ignore", log, log],
    env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" },
  });
  child.unref();
  writeFileSync(PID_FILE, String(child.pid));
  say.info(`Starting gateway ${paint.dim(`(pid ${child.pid}, log ${LOG_FILE})`)}`);

  const deadline = Date.now() + READY_TIMEOUT;
  while (Date.now() < deadline) {
    await Bun.sleep(1_000);
    if ((await probe(g)) === "up") return say.ok(`Gateway online at ${paint.cyan(baseUrl(g))}`);
    if (!child.pid || !alive(child.pid)) {
      rmSync(PID_FILE, { force: true });
      for (const l of logTail()) say.log(paint.dim(l));
      const login = logTail(50).some((l) => /cortana login/.test(l));
      throw new Error(login ? "Not signed in. Run `cortana login`, then try again." : "Gateway exited during startup.");
    }
  }
  throw new Error(`Gateway did not come up within ${READY_TIMEOUT / 1000}s; see ${LOG_FILE}`);
}

/** Stop a gateway started by `launch`. */
export async function stopGateway(): Promise<void> {
  const pid = existsSync(PID_FILE) ? Number(readFileSync(PID_FILE, "utf8")) : NaN;
  if (!pid || !alive(pid)) {
    rmSync(PID_FILE, { force: true });
    return say.info("No background gateway running.");
  }
  process.kill(pid, "SIGTERM");
  for (let i = 0; i < 20 && alive(pid); i++) await Bun.sleep(250);
  if (alive(pid)) process.kill(pid, "SIGKILL");
  rmSync(PID_FILE, { force: true });
  say.ok(`Stopped gateway ${paint.dim(`(pid ${pid})`)}`);
}

/** The gateway's model list (just the default alias if it can't be read). */
async function listModels(g: Gateway): Promise<Model[]> {
  try {
    const r = await fetch(`${baseUrl(g)}/v1/models`, {
      headers: g.apiKey ? { "x-api-key": g.apiKey } : {},
      signal: AbortSignal.timeout(5_000),
    });
    const body = (await r.json()) as { data?: { id: string; display_name?: string }[] };
    return (body.data ?? []).map((m) => ({ id: m.id, name: m.display_name ?? m.id }));
  } catch {
    return [];
  }
}

/** Start the gateway if needed, then run the client in the foreground with cortana wired in. */
export async function launchClient(name: string, args: string[], g: Gateway): Promise<number> {
  const client = CLIENTS[name]!;
  const bin = Bun.which(client.bin);
  if (!bin) throw new Error(`\`${client.bin}\` was not found on PATH. Install it first.`);
  await ensureGateway(g);
  const models = await listModels(g);
  say.info(`Launching ${paint.violet(name)}`);
  console.log();

  // npm-style .cmd/.bat shims need a shell on Windows
  const shell = process.platform === "win32" && /\.(cmd|bat)$/i.test(bin);
  const quote = (a: string) => (shell && /[\s"&|<>^]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a);
  const argv = client.args?.(bin, args) ?? args;
  const child = spawn(shell ? `"${bin}"` : bin, argv.map(quote), {
    stdio: "inherit",
    shell,
    env: { ...process.env, ...client.env(baseUrl(g), g.apiKey ?? "cortana", models) },
  });
  // the client handles Ctrl+C itself
  process.on("SIGINT", () => {});
  return await new Promise((resolve) => {
    child.on("exit", (code) => resolve(code ?? 0));
    child.on("error", (e) => {
      say.error(e.message);
      resolve(1);
    });
  });
}
