#!/usr/bin/env bun
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { CopilotDriver } from "./browser/copilot.ts";
import { discoverModels } from "./browser/models.ts";
import { cacheModels, cachedModels, loadConfig, saveConfig } from "./config.ts";
import { bareId, modelList, publicId, type ModelInfo } from "./core/models.ts";
import {
  AGENT_SHELL_SETTING,
  BYOK_SETTING,
  GIT_BASH_PROFILE,
  TARGETS,
  agentHostConfigFile,
  agentShellIsPowerShell,
  byokEnabled,
  enableByok,
  gitBashPath,
  install,
  isInstalled,
  refreshInstalls,
  setAgentShell,
  uninstall,
  vscodeUserDirs,
} from "./install.ts";
import { CHAT_URL, HOME, LoginRequiredError, firstPage, isLoginUrl, launch, saveCookies } from "./browser/context.ts";
import { SEL } from "./browser/selectors.ts";
import { DEFAULT_CHAT_BUDGET, createEngine } from "./core/engine.ts";
import { CLIENTS, launchClient, stopGateway } from "./launch.ts";
import { createServer } from "./server.ts";
import { banner, confirm, paint, say, vlen } from "./ui.ts";
import { update } from "./update.ts";
import { VERSION, refreshUpdate } from "./version.ts";

/**
 * `cortana [options] launch [options] <client> [client args…]`: everything after the client name
 * belongs to the client, so split it off before parsing our own flags.
 */
function splitLaunch(argv: string[]): [string[], string[]] {
  const at = argv.indexOf("launch");
  if (at < 0) return [argv, []];
  const takesValue = /^(-p|--port|--host|--inline-limit|--chat-budget|-m|--model)$/;
  for (let i = at + 1; i < argv.length; i++) {
    const a = argv[i]!;
    if (takesValue.test(a)) i++;
    else if (!a.startsWith("-")) return [argv.slice(0, i + 1), argv.slice(i + 1)];
  }
  return [argv, []];
}

const [ownArgs, clientArgs] = splitLaunch(Bun.argv.slice(2));

const { values: flags, positionals } = parseArgs({
  args: ownArgs,
  allowPositionals: true,
  options: {
    port: { type: "string", short: "p", default: process.env.CORTANA_PORT ?? "4141" },
    host: { type: "string", default: process.env.CORTANA_HOST ?? "127.0.0.1" },
    headed: { type: "boolean", default: false },
    "inline-limit": { type: "string", default: process.env.CORTANA_INLINE_LIMIT ?? "100000" },
    "chat-budget": { type: "string", default: process.env.CORTANA_CHAT_BUDGET ?? String(DEFAULT_CHAT_BUDGET) },
    model: { type: "string", short: "m", default: process.env.CORTANA_MODEL },
    help: { type: "boolean", short: "h" },
    version: { type: "boolean", short: "v" },
    force: { type: "boolean" },
  },
});

const cmd = positionals[0] ?? "help";

const row = (k: string, v: string, w = 18) => `    ${k}${" ".repeat(Math.max(1, w - vlen(k)))}${v}`;

const HELP = [
  `  ${paint.bold(paint.blue("usage"))}  cortana ${paint.slate("<command> [options]")}`,
  "",
  `  ${paint.bold(paint.blue("commands"))}`,
  row(paint.cyan("login"), "sign in to Copilot (opens a browser window)"),
  row(paint.cyan("serve"), "start the gateway"),
  row(`${paint.cyan("launch")} ${paint.slate("<client>")}`, "start the gateway if needed, then run a client"),
  row(paint.cyan("stop"), "stop a gateway started by launch"),
  row(`${paint.cyan("install")} ${paint.slate("<target>")}`, "add cortana's models to a client's picker for good"),
  row(`${paint.cyan("uninstall")} ${paint.slate("<target>")}`, "remove them again"),
  row(paint.cyan("doctor"), "check sign-in and Copilot UI hooks"),
  row(paint.cyan("models"), "list the models Copilot offers you"),
  row(`${paint.cyan("model")} ${paint.slate("[id]")}`, "show or set the default model"),
  row(`${paint.cyan("ask")} ${paint.slate("<prompt>")}`, "send one prompt through the full pipeline"),
  row(paint.cyan("update"), `install the latest release ${paint.dim("--force reinstalls it")}`),
  "",
  `  ${paint.bold(paint.blue("options"))}`,
  row(paint.slate("-p, --port"), `port ${paint.dim("4141")}`),
  row(paint.slate("--host"), `bind address ${paint.dim("127.0.0.1")}`),
  row(paint.slate("-m, --model"), `Copilot model for this run ${paint.dim("see `cortana models`")}`),
  row(paint.slate("--headed"), "show the browser"),
  row(paint.slate("--inline-limit"), `upload prompts longer than this as a file ${paint.dim("100000")}`),
  row(paint.slate("--chat-budget"), `chars one Copilot chat may hold; 0 = always fresh ${paint.dim(String(DEFAULT_CHAT_BUDGET))}`),
  row(paint.slate("-v, --version"), "print the version"),
  "",
].join("\n");

function serveArgs(): string[] {
  const a = ["--port", flags.port!, "--host", flags.host!, "--inline-limit", flags["inline-limit"]!, "--chat-budget", flags["chat-budget"]!];
  if (flags.model) a.push("--model", flags.model);
  return flags.headed ? [...a, "--headed"] : a;
}

async function launchCmd(name?: string) {
  if (!name || !CLIENTS[name]) {
    banner("launch");
    if (name) say.error(`Unknown client: ${name}
`);
    console.log(`  ${paint.bold(paint.blue("usage"))}  cortana launch ${paint.slate("<client> [client args…]")}
`);
    console.log(`  ${paint.bold(paint.blue("clients"))}`);
    for (const [k, c] of Object.entries(CLIENTS))
      console.log(row(paint.cyan(k), `${c.about}${Bun.which(c.bin) ? "" : paint.dim("  (not installed)")}`));
    console.log();
    if (name) process.exit(2);
    return;
  }
  banner("launch");
  const code = await launchClient(name, clientArgs, {
    host: flags.host!,
    port: Number(flags.port),
    apiKey: process.env.CORTANA_API_KEY,
    serveArgs: serveArgs(),
  });
  process.exit(code);
}

const dim = (m: string) => say.log(paint.dim(m));

/** The default model: --model / CORTANA_MODEL, else the saved choice (else the first one offered). */
const savedModel = () => {
  const m = flags.model ?? loadConfig().model;
  return m ? bareId(m) : undefined;
};
const defaultModel = (models: ModelInfo[]) => {
  const want = savedModel();
  return models.find((m) => m.id === want)?.id ?? want ?? models[0]?.id ?? "none";
};

function engineFor(d: CopilotDriver) {
  return createEngine(d, {
    chatBudget: Number(flags["chat-budget"]),
    models: { model: savedModel() },
    log: dim,
  });
}

function printModels(models: ModelInfo[]) {
  const current = defaultModel(models);
  if (!models.length) {
    say.warn("Copilot offers no named models on this plan; its own routing is used.");
    return;
  }
  say.head("models");
  for (const m of models) {
    const mark = m.id === current ? paint.mint("●") : " ";
    const about = `${m.group.label}${m.group.provider ? ` · ${m.group.provider}` : ""}`;
    console.log(`  ${mark} ${paint.cyan(publicId(m.id).padEnd(21))} ${m.label.padEnd(16)} ${paint.dim(about)}`);
  }
  console.log();
  const saved = savedModel();
  if (saved && !models.some((m) => m.id === saved))
    say.warn(`Default ${paint.cyan(publicId(saved))} is not offered; ${paint.cyan(publicId(current))} is used instead.`);
  say.info(`Clients pick one by model id; ${paint.cyan("cortana")} means the default ${paint.dim("(●)")}.`);
  say.info(`Change the default with ${paint.cyan("cortana model <id>")}.`);
}

/** Ask which model to use by default (interactive terminals only). */
async function chooseModel(models: ModelInfo[]): Promise<void> {
  const current = defaultModel(models);
  if (!process.stdin.isTTY || !models.length) return;
  console.log();
  say.head("default model");
  models.forEach((m, i) => {
    const mark = m.id === current ? paint.mint(" (current)") : "";
    console.log(`    ${paint.slate(String(i + 1).padStart(2))}  ${m.label}${paint.dim(` · ${m.group.provider ?? m.group.label}`)}${mark}`);
  });
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await rl.question(`
  Pick a number ${paint.dim("(Enter keeps the current one)")}: `)).trim();
  rl.close();
  const pick = models[Number(answer) - 1];
  if (pick) {
    saveConfig({ model: pick.id });
    say.ok(`Default model: ${paint.cyan(publicId(pick.id))}`);
  }
}

function driver(headed = flags.headed!) {
  return new CopilotDriver({
    headless: !headed,
    inlineLimit: Number(flags["inline-limit"]),
    uploadDir: process.env.CORTANA_UPLOAD_DIR ?? "cortana",
    log: dim,
    workIq: process.env.CORTANA_WORK_IQ ? process.env.CORTANA_WORK_IQ === "1" : (loadConfig().workIq ?? false),
    onModels: onModels,
  });
}

/** Remember the models Copilot offers, and keep installed client entries in step with them. */
function onModels(models: ModelInfo[]) {
  cacheModels(models);
  syncInstalls();
}

function syncInstalls() {
  const known = cachedModels();
  if (!known.length) return;
  for (const f of refreshInstalls(modelList(known, savedModel()))) dim(`Updated cortana's models in ${f}`);
}

const gatewayBase = () => `http://${flags.host === "0.0.0.0" ? "127.0.0.1" : flags.host}:${flags.port}`;

/** VS Code's Copilot harness only lists BYOK models with this setting on. */
async function checkByok() {
  for (const dir of vscodeUserDirs()) {
    const file = join(dir, "settings.json");
    const text = existsSync(file) ? readFileSync(file, "utf8") : "";
    try {
      if (byokEnabled(text)) continue;
      const where = paint.dim(file);
      if (await confirm(`Turn on ${paint.cyan(BYOK_SETTING)} in ${where}? It lets the Copilot agent harness use cortana.`)) {
        writeFileSync(file, enableByok(text));
        say.ok(`Turned on ${paint.cyan(BYOK_SETTING)}`);
      } else say.info(`Set ${paint.cyan(BYOK_SETTING)} to true in ${where} to use cortana with the Copilot agent harness.`);
    } catch (e) {
      say.warn(`Couldn't read ${file}: ${(e as Error).message}`);
    }
  }
}

/** On Windows VS Code agents get PowerShell unless told otherwise; offer Git Bash instead. */
async function checkAgentShell() {
  if (process.platform !== "win32") return;
  const bash = gitBashPath();
  for (const dir of vscodeUserDirs()) {
    const file = join(dir, "settings.json");
    const host = agentHostConfigFile(dir);
    try {
      const text = existsSync(file) ? readFileSync(file, "utf8") : "";
      if (!agentShellIsPowerShell(text, existsSync(host) ? readFileSync(host, "utf8") : undefined)) continue;
      const setting = `${paint.cyan(AGENT_SHELL_SETTING)} = "${GIT_BASH_PROFILE}"`;
      say.info(`VS Code agents run commands in PowerShell here, so models get PowerShell tools instead of bash.`);
      if (!bash) say.info(`Install Git for Windows, then set ${setting} in ${paint.dim(file)} to switch.`);
      else if (await confirm(`Use Git Bash for VS Code agents? Sets ${setting} in ${paint.dim(file)}.`)) {
        writeFileSync(file, setAgentShell(text));
        say.ok(`VS Code agents will use Git Bash ${paint.dim("(new agent sessions)")}`);
      } else say.info(`To switch later, set ${setting} in ${paint.dim(file)}.`);
    } catch (e) {
      say.warn(`Couldn't read ${file}: ${(e as Error).message}`);
    }
  }
}

async function installCmd(name: string | undefined, remove: boolean) {
  const verb = remove ? "uninstall" : "install";
  banner(verb);
  const target = name ? TARGETS[name] : undefined;
  if (!target) {
    if (name) say.error(`Unknown target: ${name}
`);
    console.log(`  ${paint.bold(paint.blue("usage"))}  cortana ${verb} ${paint.slate("<target>")}
`);
    console.log(`  ${paint.bold(paint.blue("targets"))}`);
    for (const [k, t] of Object.entries(TARGETS)) {
      const state = !t.files().length ? paint.dim("  (not found)") : isInstalled(t) ? paint.mint("  (installed)") : "";
      console.log(row(paint.cyan(k), `${t.about}${state}`));
    }
    console.log();
    if (name) process.exit(2);
    return;
  }
  if (!target.files().length) throw new Error(`${name} was not found on this machine.`);

  const known = cachedModels();
  const results = remove ? uninstall(target) : install(target, modelList(known, savedModel()), gatewayBase(), !!process.env.CORTANA_API_KEY);
  let failed = false;
  for (const r of results) {
    if (r.error) {
      failed = true;
      say.error(`${r.file}: ${r.error}`);
    } else if (remove) say.ok(`${r.changed ? "Removed cortana from" : "cortana was not in"} ${paint.dim(r.file)}`);
    else say.ok(`${r.changed ? "Added cortana to" : "Already up to date:"} ${paint.dim(r.file)}`);
  }
  if (failed) process.exit(1);
  if (remove) return;

  if (name === "vscode") {
    await checkByok();
    await checkAgentShell();
  }
  console.log();
  if (!known.length)
    say.warn(`Only the ${paint.cyan("cortana")} alias was added: run ${paint.cyan("cortana login")} to read Copilot's models.`);
  else say.info(`${known.length + 1} models added. They update on their own when Copilot's list changes.`);
  if (process.env.CORTANA_API_KEY)
    say.info(
      name === "vscode"
        ? "VS Code asks for CORTANA_API_KEY once and keeps it in its secret storage."
        : `${name === "pi" ? "pi" : "OpenCode"} reads the key from CORTANA_API_KEY.`,
    );
  say.info(`The client doesn't start the gateway: run ${paint.cyan("cortana serve")} (or any ${paint.cyan("cortana launch")}) first.`);
  if (name === "vscode") say.info(paint.slate("Reload VS Code if the models don't appear in the picker."));
  if (name === "pi") say.info(paint.slate(`Pick one with ${paint.cyan("/model")} in pi, or start pi with ${paint.cyan("--model cortana/cortana")}.`));
}

async function login() {
  banner("login");
  say.info("Sign in in the browser window. It closes on its own once Copilot loads.");
  const ctx = await launch({ headless: false });
  const page = await firstPage(ctx);
  await page.goto(CHAT_URL);
  const deadline = Date.now() + 10 * 60_000;
  while (Date.now() < deadline) {
    if (!isLoginUrl(page.url()) && (await page.locator(SEL.composer).isVisible().catch(() => false))) {
      await page.waitForTimeout(2_000);
      await saveCookies(ctx);
      const models = await discoverModels(page).catch(() => []);
      onModels(models);
      await ctx.close();
      say.ok(`Signed in. Session saved to ${paint.dim(HOME)}`);
      await chooseModel(models);
      return;
    }
    await page.waitForTimeout(1_000);
  }
  await ctx.close();
  throw new Error("Timed out waiting for sign-in");
}

async function serve() {
  banner("serve");
  const d = driver();
  await d.start();
  const port = Number(flags.port);
  const apiKey = process.env.CORTANA_API_KEY;
  const server = createServer(engineFor(d), { port, hostname: flags.host, apiKey, log: say.log });
  const base = `http://${flags.host}:${server.port}`;
  say.ok(`Online at ${paint.cyan(base)}`);
  say.kv("anthropic", `${base}/v1/messages`);
  say.kv("openai", `${base}/v1/chat/completions`);
  say.kv("model", d.models().length ? `${publicId(defaultModel(d.models()))}${paint.dim(`  (${d.models().length} offered, see /v1/models)`)}` : paint.dim("Copilot's routing (no named models offered)"));
  if (apiKey) say.kv("auth", "CORTANA_API_KEY required");
  console.log();
  say.info(paint.slate("Waiting for requests. Ctrl+C to stop."));
  console.log();

  const shutdown = async () => {
    say.info("Shutting down");
    server.stop(true);
    await d.stop().catch(() => {});
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

async function doctor() {
  banner("doctor");
  const d = driver();
  try {
    await d.start();
    const res = await d.check();
    const label: Record<string, string> = { signedIn: "signed in", composer: "chat composer", fileInput: "file upload", modelPicker: "model picker" };
    for (const [k, v] of Object.entries(res)) (v ? say.ok : say.error)(`${(label[k] ?? k).padEnd(14)} ${v ? paint.slate("ok") : paint.red("missing")}`);
    console.log();
    if (Object.values(res).every(Boolean)) say.ok(paint.bold("Ready"));
    else say.warn(`Run ${paint.cyan("cortana login")}, or update ${paint.slate("src/browser/selectors.ts")} if the Copilot UI changed.`);
  } finally {
    await d.stop();
  }
}

async function models() {
  banner("models");
  const d = driver();
  try {
    await d.start();
    printModels(d.models());
  } finally {
    await d.stop();
  }
}

async function model(id?: string) {
  banner("model");
  const known = cachedModels();
  if (!id) {
    if (known.length) printModels(known);
    else say.info(`Default model: ${paint.cyan(savedModel() ?? "not set")}. Run ${paint.cyan("cortana models")} to see what Copilot offers.`);
    return;
  }
  const want = bareId(id);
  if (known.length && !known.some((m) => m.id === want)) {
    say.error(`Copilot didn't offer ${paint.cyan(publicId(want))} last time it was checked.`);
    printModels(known);
    process.exit(2);
  }
  saveConfig({ model: want });
  syncInstalls();
  say.ok(`Default model: ${paint.cyan(publicId(want))}`);
  say.info(paint.slate("A running gateway picks this up when restarted (cortana stop)."));
}

async function ask(prompt: string) {
  const d = driver();
  await d.start();
  try {
    const t0 = Date.now();
    const c = await engineFor(d).complete({
      model: "cortana",
      system: "",
      toolChoice: "auto",
      messages: [{ role: "user", content: prompt }],
      tools: [
        {
          name: "Bash",
          description: "Run a shell command and return its output.",
          parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] },
        },
      ],
    });
    if (c.text) console.log("\n" + c.text.replace(/^/gm, "  ") + "\n");
    for (const t of c.toolCalls) say.info(`${paint.violet(t.name)} ${JSON.stringify(t.arguments)}`);
    say.log(paint.dim(`${c.stopReason} · ${((Date.now() - t0) / 1000).toFixed(1)}s`));
  } finally {
    await d.stop();
  }
}

// Look for a newer release at most once a day; the banner shows it from the next run on.
if (!flags.version && cmd !== "version" && cmd !== "update") refreshUpdate().catch(() => {});

try {
  if (flags.version || cmd === "version") console.log(VERSION);
  else if (flags.help || cmd === "help") {
    banner();
    console.log(HELP);
  } else if (cmd === "login") await login();
  else if (cmd === "serve") await serve();
  else if (cmd === "launch") await launchCmd(positionals[1]);
  else if (cmd === "stop") await stopGateway();
  else if (cmd === "install" || cmd === "uninstall") await installCmd(positionals[1], cmd === "uninstall");
  else if (cmd === "doctor") await doctor();
  else if (cmd === "models") await models();
  else if (cmd === "model") await model(positionals[1]);
  else if (cmd === "update") {
    banner("update");
    process.exit(await update({ force: flags.force }));
  } else if (cmd === "ask") await ask(positionals.slice(1).join(" ") || "Say hello.");
  else {
    banner();
    say.error(`Unknown command: ${cmd}`);
    console.log("\n" + HELP);
    process.exit(2);
  }
} catch (e) {
  say.error(e instanceof LoginRequiredError ? e.message : `${(e as Error).message}`);
  process.exit(1);
}
