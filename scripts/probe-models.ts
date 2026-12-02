/**
 * Model-picker probe: opens Copilot with the cortana profile and records the composer toolbar,
 * then opens every menu-like control near the composer and records what it offers
 * (including submenus) to ~/.cortana/probe/models-*. Sends no message.
 *
 *   bun run scripts/probe-models.ts [--headed]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CHAT_URL, HOME, firstPage, isLoginUrl, launch } from "../src/browser/context.ts";
import { SEL } from "../src/browser/selectors.ts";

const OUT = join(HOME, "probe");
mkdirSync(OUT, { recursive: true });
const ctx = await launch({ headless: !process.argv.includes("--headed") });
const page = await firstPage(ctx);
await page.goto(CHAT_URL);
const deadline = Date.now() + 90_000;
while (Date.now() < deadline) {
  if (isLoginUrl(page.url())) throw new Error("not signed in; run `cortana login`");
  if (await page.locator(SEL.composer).isVisible().catch(() => false)) break;
  await page.waitForTimeout(500);
}
await page.waitForTimeout(3_000);

const buttons = () =>
  page.evaluate(() =>
    [...document.querySelectorAll("button, [role=button], [role=combobox], [role=menuitem], [role=menuitemradio], [role=option]")]
      .filter((e) => (e as HTMLElement).offsetParent !== null)
      .map((e) => ({
        tag: e.tagName.toLowerCase(),
        role: e.getAttribute("role") ?? undefined,
        aria: e.getAttribute("aria-label") ?? undefined,
        haspopup: e.getAttribute("aria-haspopup") ?? undefined,
        expanded: e.getAttribute("aria-expanded") ?? undefined,
        checked: e.getAttribute("aria-checked") ?? undefined,
        testid: e.getAttribute("data-testid") ?? undefined,
        id: e.id || undefined,
        text: (e.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 100) || undefined,
      })),
  );

writeFileSync(join(OUT, "models-buttons.json"), JSON.stringify(await buttons(), null, 2));
writeFileSync(join(OUT, "models-page.aria.yml"), await page.locator("body").ariaSnapshot());
await page.screenshot({ path: join(OUT, "models-page.png") });

// Open the model selector and record its menu, then each submenu.
const menuItems = () =>
  page.evaluate(() =>
    [...document.querySelectorAll("[role=menu]")].filter((m) => (m as HTMLElement).offsetParent !== null || m.getClientRects().length > 0).map((m) => ({
      menu: m.getAttribute("aria-label") ?? m.id,
      items: [...m.querySelectorAll("[role^=menuitem], [role=option], [role=group], [role=presentation]")].map((e) => ({
        role: e.getAttribute("role"),
        aria: e.getAttribute("aria-label") ?? undefined,
        haspopup: e.getAttribute("aria-haspopup") ?? undefined,
        checked: e.getAttribute("aria-checked") ?? undefined,
        disabled: e.getAttribute("aria-disabled") ?? undefined,
        testid: e.getAttribute("data-testid") ?? undefined,
        id: e.id || undefined,
        text: (e.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 160),
      })),
      html: m.outerHTML.length > 20000 ? m.outerHTML.slice(0, 20000) : m.outerHTML,
    })),
  );
const picker = page.locator('button[aria-label$="Model Selector"]');
await picker.click();
await page.waitForTimeout(1_000);
const result: Record<string, unknown> = { top: await menuItems() };
await page.screenshot({ path: join(OUT, "models-menu.png") });
const subs = page.locator("[role=menu] [role^=menuitem][aria-haspopup]:visible");
for (let i = 0; i < (await subs.count()); i++) {
  const s = subs.nth(i);
  const label = (await s.innerText()).trim();
  await s.hover();
  await page.waitForTimeout(800);
  if ((await page.locator("[role=menu]").count()) < 2) {
    await s.click();
    await page.waitForTimeout(800);
  }
  result[`sub:${label}`] = await menuItems();
  await page.screenshot({ path: join(OUT, `models-sub-${i}.png`) });
}
writeFileSync(join(OUT, "models-menu.json"), JSON.stringify(result, null, 2));
await page.keyboard.press("Escape");
console.log("wrote", OUT);
await ctx.close();
