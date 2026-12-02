#!/usr/bin/env bun
import { parseArgs } from "node:util";
import { CopilotDriver } from "./browser/copilot.ts";
import { CHAT_URL, HOME, LoginRequiredError, firstPage, isLoginUrl, launch, saveCookies } from "./browser/context.ts";
import { SEL } from "./browser/selectors.ts";
import { DEFAULT_CHAT_BUDGET, createEngine } from "./core/engine.ts";
import { createServer } from "./server.ts";
import { banner, paint, say } from "./ui.ts";

const { values: flags, positionals } = parseArgs({
  args: Bun.argv.slice(2),
  allowPositionals: true,
  options: {
    port: { type: "string", short: "p", default: process.env.CORTANA_PORT ?? "4141" },
    host: { type: "string", default: process.env.CORTANA_HOST ?? "127.0.0.1" },
    headed: { type: "boolean", default: false },
    "inline-limit": { type: "string", default: process.env.CORTANA_INLINE_LIMIT ?? "100000" },
    "chat-budget": { type: "string", default: process.env.CORTANA_CHAT_BUDGET ?? String(DEFAULT_CHAT_BUDGET) },
    help: { type: "boolean", short: "h" },
  },
});

const cmd = positionals[0] ?? "help";

const HELP = `${paint.bold("usage")}  cortana <command> [options]

  ${paint.cyan("login")}             sign in to Copilot (opens a browser window)
  ${paint.cyan("serve")}             start the gateway
  ${paint.cyan("doctor")}            check sign-in and Copilot UI hooks
  ${paint.cyan("ask")} ${paint.dim("<prompt>")}      send one prompt through the full pipeline

  ${paint.dim("-p, --port")}        port (4141)
  ${paint.dim("--host")}            bind address (127.0.0.1)
  ${paint.dim("--headed")}          show the browser
  ${paint.dim("--inline-limit")}    upload prompts longer than this as a file (100000)
  ${paint.dim("--chat-budget")}     chars one Copilot chat may hold before starting fresh; 0 = always fresh (${DEFAULT_CHAT_BUDGET})
`;

const dim = (m: string) => say.log(paint.dim(m));

function engineFor(d: CopilotDriver) {
  return createEngine(d, { chatBudget: Number(flags["chat-budget"]), log: dim });
}

function driver(headed = flags.headed!) {
  return new CopilotDriver({
    headless: !headed,
    inlineLimit: Number(flags["inline-limit"]),
    log: dim,
  });
}

async function login() {
  banner("sign-in");
  say.info("Sign in in the browser window. It closes on its own once Copilot loads.");
  const ctx = await launch({ headless: false });
  const page = await firstPage(ctx);
  await page.goto(CHAT_URL);
  const deadline = Date.now() + 10 * 60_000;
  while (Date.now() < deadline) {
    if (!isLoginUrl(page.url()) && (await page.locator(SEL.composer).isVisible().catch(() => false))) {
      await page.waitForTimeout(2_000);
      await saveCookies(ctx);
      await ctx.close();
      say.ok(`Signed in. Session saved to ${paint.dim(HOME)}`);
      return;
    }
    await page.waitForTimeout(1_000);
  }
  await ctx.close();
  throw new Error("Timed out waiting for sign-in");
}

async function serve() {
  banner("gateway");
  const d = driver();
  await d.start();
  const port = Number(flags.port);
  const apiKey = process.env.CORTANA_API_KEY;
  const server = createServer(engineFor(d), { port, hostname: flags.host, apiKey, log: say.log });
  const base = `http://${flags.host}:${server.port}`;
  say.ok(`Online at ${paint.cyan(base)}`);
  say.kv("anthropic", `${base}/v1/messages`);
  say.kv("openai", `${base}/v1/chat/completions`);
  if (apiKey) say.kv("auth", "CORTANA_API_KEY required");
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
    for (const [k, v] of Object.entries(res)) (v ? say.ok : say.error)(k);
    if (Object.values(res).every(Boolean)) say.ok("Ready");
  } finally {
    await d.stop();
  }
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
    if (c.text) console.log("\n" + c.text + "\n");
    for (const t of c.toolCalls) say.info(`${paint.violet(t.name)} ${JSON.stringify(t.arguments)}`);
    say.log(paint.dim(`${c.stopReason} · ${((Date.now() - t0) / 1000).toFixed(1)}s`));
  } finally {
    await d.stop();
  }
}

try {
  if (flags.help || cmd === "help") {
    banner();
    console.log(HELP);
  } else if (cmd === "login") await login();
  else if (cmd === "serve") await serve();
  else if (cmd === "doctor") await doctor();
  else if (cmd === "ask") await ask(positionals.slice(1).join(" ") || "Say hello.");
  else {
    say.error(`Unknown command: ${cmd}`);
    console.log(HELP);
    process.exit(2);
  }
} catch (e) {
  say.error(e instanceof LoginRequiredError ? e.message : `${(e as Error).message}`);
  process.exit(1);
}
