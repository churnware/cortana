/**
 * Upload probe: records the composer's file inputs before and after opening the "+" (sources) menu,
 * and what that menu offers, to ~/.cortana/probe/upload-*. Sends no message.
 *
 *   bun run scripts/probe-upload.ts [--headed]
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

const inputs = () =>
  page.evaluate(() =>
    [...document.querySelectorAll('input[type="file"]')].map((e) => ({
      id: e.id || undefined,
      accept: e.getAttribute("accept") ?? undefined,
      multiple: e.hasAttribute("multiple"),
      testid: e.getAttribute("data-testid") ?? undefined,
      aria: e.getAttribute("aria-label") ?? undefined,
      parent: e.parentElement?.outerHTML.slice(0, 300),
    })),
  );
const menu = () =>
  page.locator("[role=menu]:visible [role^=menuitem]").evaluateAll((es) =>
    es.map((e) => ({
      role: e.getAttribute("role"),
      testid: e.getAttribute("data-testid") ?? undefined,
      id: e.id || undefined,
      haspopup: e.getAttribute("aria-haspopup") ?? undefined,
      text: (e as HTMLElement).innerText.replace(/\s+/g, " ").trim(),
    })),
  );

const out: Record<string, unknown> = { before: await inputs() };
await page.locator('[data-testid="PlusMenuButton"]').click();
await page.waitForTimeout(1_000);
out.plusMenu = await menu();
out.afterPlus = await inputs();
await page.screenshot({ path: join(OUT, "upload-plus.png") });
// open any submenu that looks like upload
const up = page.locator("[role=menu]:visible [role^=menuitem]", { hasText: /upload|file|computer|device/i });
if (await up.count()) {
  await up.first().hover();
  await page.waitForTimeout(800);
  out.uploadSub = await menu();
  out.afterUploadHover = await inputs();
  await page.screenshot({ path: join(OUT, "upload-sub.png") });
}
writeFileSync(join(OUT, "upload.json"), JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
await ctx.close();
