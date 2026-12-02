/**
 * Work IQ probe: records the switch's state, turns it off, then checks whether that survives a new
 * chat and a reload; finally restores the original state. Sends no message.
 *
 *   bun run scripts/probe-workiq.ts
 */
import { CHAT_URL, firstPage, isLoginUrl, launch } from "../src/browser/context.ts";
import { SEL } from "../src/browser/selectors.ts";

const ctx = await launch({ headless: true });
const page = await firstPage(ctx);
const sw = page.locator('[role=switch][aria-label="Work IQ"]');
async function ready() {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (isLoginUrl(page.url())) throw new Error("not signed in");
    if (await page.locator(SEL.composer).isVisible().catch(() => false)) break;
    await page.waitForTimeout(500);
  }
  await page.waitForTimeout(2_500);
}
const state = async (tag: string) =>
  console.log(tag.padEnd(14), (await sw.count()) ? await sw.getAttribute("aria-checked") : "absent", await sw.getAttribute("title").catch(() => null));

await page.goto(CHAT_URL);
await ready();
await state("initial");
const original = await sw.getAttribute("aria-checked");
if (original === "true") await sw.click();
await page.waitForTimeout(1_000);
await state("after click");
console.log("dialogs:", await page.locator("[role=dialog]:visible, [role=alertdialog]:visible").count());
await page.locator('[data-testid="nav-toggle-button"]').count(); // keep page alive
await page.goto(CHAT_URL);
await ready();
await state("new chat");
await page.reload();
await ready();
await state("reload");
if ((await sw.getAttribute("aria-checked")) !== original) await sw.click();
await page.waitForTimeout(800);
await state("restored");
await ctx.close();
