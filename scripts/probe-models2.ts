/**
 * Probe how model and mode choices interact: pick a GPT model, re-open the menu, pick Think deeper,
 * re-open again, then open a new chat / reload to see what persists. Writes ~/.cortana/probe/models2-*.
 *
 *   bun run scripts/probe-models2.ts ["GPT-6.2 Sol"]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CHAT_URL, HOME, firstPage, isLoginUrl, launch } from "../src/browser/context.ts";
import { SEL } from "../src/browser/selectors.ts";

const model = process.argv[2] ?? "GPT-6.2 Sol";
const OUT = join(HOME, "probe");
mkdirSync(OUT, { recursive: true });
const ctx = await launch({ headless: true });
const page = await firstPage(ctx);
const log: string[] = [];
const note = (s: string) => (log.push(s), console.log(s));

async function ready() {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (isLoginUrl(page.url())) throw new Error("not signed in");
    if (await page.locator(SEL.composer).isVisible().catch(() => false)) break;
    await page.waitForTimeout(500);
  }
  await page.waitForTimeout(2_500);
}
const picker = page.locator('button[aria-label$="Model Selector"]');
async function state(tag: string) {
  note(`-- ${tag}: picker="${await picker.getAttribute("aria-label")}"`);
  await picker.click();
  await page.waitForTimeout(800);
  const items = await page
    .locator("[role=menu]:visible [role^=menuitem]")
    .evaluateAll((es) => es.map((e) => `${e.getAttribute("data-testid")} [${e.getAttribute("aria-checked")}] ${(e.textContent ?? "").trim()}`));
  for (const i of items) note(`   ${i}`);
  const gpt = page.locator('[role=menu]:visible [data-testid="gptSubMenuModelTrigger-OpenAI"][aria-haspopup]');
  if (await gpt.count()) {
    await gpt.hover();
    await page.waitForTimeout(800);
    const sub = await page
      .locator('[role=menu]:visible [role=menuitemradio][data-testid="gptSubMenuModelTrigger-OpenAI"]')
      .evaluateAll((es) => es.map((e) => `[${e.getAttribute("aria-checked")}] ${(e.textContent ?? "").trim()}`));
    for (const i of sub) note(`     sub ${i}`);
  }
  await page.screenshot({ path: join(OUT, `models2-${tag}.png`) });
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);
}

await page.goto(CHAT_URL);
await ready();
await state("initial");

// pick the model
await picker.click();
await page.waitForTimeout(600);
await page.locator('[role=menu]:visible [data-testid="gptSubMenuModelTrigger-OpenAI"][aria-haspopup]').hover();
await page.waitForTimeout(600);
await page.locator('[role=menu]:visible [role=menuitemradio]', { hasText: new RegExp(`^${model}$`) }).click();
await page.waitForTimeout(1_000);
await state("after-model");

// pick Think deeper
await picker.click();
await page.waitForTimeout(600);
await page.locator('[role=menu]:visible [data-testid="gptSubMenuModelTrigger-Reasoning"]').click();
await page.waitForTimeout(1_000);
await state("after-think");

// new chat via URL
await page.goto(CHAT_URL);
await ready();
await state("after-reload");

// restore Auto so the user's UI is as it was
await picker.click();
await page.waitForTimeout(600);
await page.locator('[role=menu]:visible [data-testid="gptSubMenuModelTrigger-Magic"]').click();
await page.waitForTimeout(800);
await state("restored");

writeFileSync(join(OUT, "models2.log"), log.join("\n"));
await ctx.close();
