/**
 * Discovery probe: opens Copilot with the cortana profile, waits for you to be signed in,
 * sends a test message and records the DOM / accessibility tree / network traffic to
 * ~/.cortana/probe so selectors and the reply-stream format can be pinned down.
 *
 *   bun run scripts/probe.ts [message]
 */
import { mkdirSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { CHAT_URL, HOME, firstPage, isLoginUrl, launch } from "../src/browser/context.ts";

const OUT = join(HOME, "probe");
mkdirSync(OUT, { recursive: true });
const msg =
  process.argv[2] ??
  'Reply with the word PONG, then this exact block:\n```tool_call\n{"name": "Read", "arguments": {"file_path": "a_b.ts"}}\n```';

const ctx = await launch({ headless: false });
const page = await firstPage(ctx);
const wsLog = join(OUT, "ws.log");
const netLog = join(OUT, "net.log");
writeFileSync(wsLog, "");
writeFileSync(netLog, "");

page.on("websocket", (ws) => {
  appendFileSync(wsLog, `\n### OPEN ${ws.url()}\n`);
  ws.on("framesent", (f) => appendFileSync(wsLog, `>> ${String(f.payload).slice(0, 4000)}\n`));
  ws.on("framereceived", (f) => appendFileSync(wsLog, `<< ${String(f.payload).slice(0, 4000)}\n`));
  ws.on("close", () => appendFileSync(wsLog, `### CLOSE ${ws.url()}\n`));
});
page.on("response", async (r) => {
  const ct = r.headers()["content-type"] ?? "";
  appendFileSync(netLog, `${r.request().method()} ${r.status()} ${ct} ${r.url().slice(0, 300)}\n`);
});

await page.goto(CHAT_URL);
console.log("Waiting for Copilot (sign in in the browser window if asked)...");
const deadline = Date.now() + 10 * 60_000;
while (Date.now() < deadline) {
  if (!isLoginUrl(page.url()) && (await page.locator('[contenteditable="true"], textarea').count()) > 0) break;
  await page.waitForTimeout(1000);
}
await page.waitForTimeout(4000);
console.log("Signed in at", page.url());

const describe = () =>
  page.evaluate(() => {
    const pick = (el: Element) => ({
      tag: el.tagName.toLowerCase(),
      id: el.id || undefined,
      role: el.getAttribute("role") || undefined,
      aria: el.getAttribute("aria-label") || undefined,
      testid: el.getAttribute("data-testid") || undefined,
      cls: (el.getAttribute("class") || "").slice(0, 120) || undefined,
      text: (el.textContent || "").trim().slice(0, 80) || undefined,
    });
    return {
      editors: [...document.querySelectorAll('[contenteditable="true"], textarea, input[type="text"]')].map(pick),
      buttons: [...document.querySelectorAll("button, [role=button]")].map(pick),
      fileInputs: [...document.querySelectorAll('input[type="file"]')].map((e) => ({ ...pick(e), accept: e.getAttribute("accept") })),
      testids: [...new Set([...document.querySelectorAll("[data-testid]")].map((e) => e.getAttribute("data-testid")))],
    };
  });

writeFileSync(join(OUT, "before.json"), JSON.stringify(await describe(), null, 2));
writeFileSync(join(OUT, "before.aria.yml"), await page.locator("body").ariaSnapshot());

const editor = page.locator('[contenteditable="true"], textarea').first();
await editor.click();
await editor.fill(msg);
await page.keyboard.press("Enter");
console.log("Sent test message; recording for 60s...");
await page.waitForTimeout(60_000);

writeFileSync(join(OUT, "after.json"), JSON.stringify(await describe(), null, 2));
writeFileSync(join(OUT, "after.aria.yml"), await page.locator("body").ariaSnapshot());
writeFileSync(join(OUT, "after.html"), await page.content());
await page.screenshot({ path: join(OUT, "after.png"), fullPage: false });

// Measure the composer length limit, if any.
const big = "x".repeat(200_000);
await editor.fill(big);
const len = await editor.evaluate((e) => ((e as HTMLTextAreaElement).value ?? e.textContent ?? "").length);
writeFileSync(join(OUT, "limit.txt"), `fill(200000) -> composer holds ${len} chars\n`);
writeFileSync(join(OUT, "after-big.aria.yml"), await page.locator("body").ariaSnapshot());
await editor.fill("");

console.log("Probe written to", OUT);
await ctx.close();
