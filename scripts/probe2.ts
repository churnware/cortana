/**
 * Second probe: headless run that validates the reply-capture strategy.
 *  - clipboard interception of "Copy Response" (raw markdown with fences)
 *  - a large prompt is accepted and answered
 *  - which buttons appear while generating (stop control)
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { CHAT_URL, HOME, firstPage, isLoginUrl, launch } from "../src/browser/context.ts";

const OUT = join(HOME, "probe");
const headless = !process.argv.includes("--headed");
const ctx = await launch({ headless });
await ctx.addInitScript(() => {
  const w = window as unknown as { __cortanaClip: string[] };
  w.__cortanaClip = [];
  const clip = navigator.clipboard;
  if (clip) {
    clip.writeText = async (t: string) => void w.__cortanaClip.push(t);
    clip.write = async (items: ClipboardItem[]) => {
      for (const it of items)
        if (it.types.includes("text/plain")) w.__cortanaClip.push(await (await it.getType("text/plain")).text());
    };
  }
  document.addEventListener("copy", (e) => {
    const t = e.clipboardData?.getData("text/plain");
    if (t) w.__cortanaClip.push(t);
  });
});
const page = await firstPage(ctx);
await page.goto(CHAT_URL);
const editor = page.locator("#m365-chat-editor-target-element");
await editor.waitFor({ timeout: 60_000 }).catch(() => {});
if (isLoginUrl(page.url()) || !(await editor.isVisible())) {
  console.log("NOT SIGNED IN / composer missing", page.url().split("?")[0]);
  await ctx.close();
  process.exit(1);
}
console.log("composer ready, headless =", headless);

const report: Record<string, unknown> = {};
async function ask(prompt: string, label: string) {
  const before = await page.locator('[data-testid="CopyButtonTestId"]').count();
  await editor.click();
  await editor.fill(prompt);
  const t0 = Date.now();
  await page.keyboard.press("Enter");
  const seen = new Set<string>();
  while (Date.now() - t0 < 180_000) {
    const labels = await page.locator("button[aria-label]").evaluateAll((bs) => bs.map((b) => b.getAttribute("aria-label")!));
    labels.forEach((l) => seen.add(l));
    const loading = await page.locator('[data-testid="loading-message"]').count();
    const copies = await page.locator('[data-testid="CopyButtonTestId"]').count();
    if (copies > before && loading === 0) break;
    await page.waitForTimeout(500);
  }
  const secs = (Date.now() - t0) / 1000;
  await page.locator('[data-testid="CopyButtonTestId"]').last().click();
  await page.waitForTimeout(500);
  const clip = await page.evaluate(() => (window as unknown as { __cortanaClip: string[] }).__cortanaClip.slice());
  const domText = await page.locator('[data-testid="lastChatMessage"] [data-testid="markdown-reply"]').last().innerText().catch(() => "");
  report[label] = { secs, clip: clip.at(-1), domText: domText.slice(0, 500), buttonsSeen: [...seen] };
  console.log(label, "done in", secs, "s");
}

await ask(
  'Reply with one sentence of prose, then exactly this block and nothing after it:\n```tool_call\n{"name": "Bash", "arguments": {"command": "echo a_b && ls *.ts"}}\n```',
  "small",
);
const filler = Array.from({ length: 1200 }, (_, i) => `line ${i}: lorem ipsum dolor sit amet consectetur`).join("\n");
await ask(`The following is filler text, ignore it.\n${filler}\n\nNow reply with exactly: BIG-OK ${filler.length}`, "big");

writeFileSync(join(OUT, "probe2.json"), JSON.stringify(report, null, 2));
await page.screenshot({ path: join(OUT, "probe2.png") });
await ctx.close();
