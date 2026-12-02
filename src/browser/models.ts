import type { Page } from "playwright";
import { slug, type ModelInfo } from "../core/models.ts";
import { SEL } from "./selectors.ts";

/** "Title\nDescription" (innerText puts block children on separate lines). */
function split(text: string): { label: string; description?: string } {
  const [label = "", ...rest] = text.split(/\n+/).map((s) => s.trim()).filter(Boolean);
  return { label, description: rest.join(" ") || undefined };
}

async function closeMenus(page: Page): Promise<void> {
  for (let i = 0; i < 3 && (await page.locator(SEL.openMenu).count()); i++) {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(200);
  }
}

async function openPicker(page: Page): Promise<void> {
  await closeMenus(page);
  await page.locator(SEL.modelPicker).click({ timeout: 5_000 });
  await page.locator(SEL.modelRadio).first().waitFor({ timeout: 5_000 });
}

/** The label the picker currently shows, e.g. "Auto" or "GPT-6.2 Sol". */
export async function currentModelLabel(page: Page): Promise<string | undefined> {
  const aria = await page.locator(SEL.modelPicker).getAttribute("aria-label", { timeout: 2_000 }).catch(() => null);
  return aria?.replace(/,\s*Model Selector$/i, "").trim() || undefined;
}

/** Read every choice the model picker offers (top-level modes and each submenu's models). */
export async function discoverModels(page: Page): Promise<ModelInfo[]> {
  if (!(await page.locator(SEL.modelPicker).count())) return [];
  await openPicker(page);
  const out: ModelInfo[] = [];
  try {
    const top = await page.locator(SEL.modelRadio).evaluateAll((es) =>
      es.map((e) => ({ testId: e.getAttribute("data-testid") ?? "", text: (e as HTMLElement).innerText })),
    );
    for (const t of top) {
      const { label, description } = split(t.text);
      if (label) out.push({ id: slug(label), label, description, kind: "mode", testId: t.testId });
    }
    const groups = await page.locator(SEL.modelSubmenu).evaluateAll((es) =>
      es.map((e) => ({ testId: e.getAttribute("data-testid") ?? "", text: (e as HTMLElement).innerText })),
    );
    for (const g of groups) {
      const { label, description: provider } = split(g.text);
      await page.locator(`${SEL.modelSubmenu}[data-testid="${g.testId}"]`).hover();
      const items = page.locator(`${SEL.openMenu} [role=menuitemradio][data-testid="${g.testId}"]`);
      await items.first().waitFor({ timeout: 3_000 }).catch(() => {});
      for (const text of await items.evaluateAll((es) => es.map((e) => (e as HTMLElement).innerText))) {
        const m = split(text);
        if (m.label)
          out.push({ id: slug(m.label), label: m.label, description: m.description, kind: "model", testId: g.testId, group: { label, provider, testId: g.testId } });
      }
    }
  } finally {
    await closeMenus(page);
  }
  // Ids must be unique; suffix a clash with its group (never seen, but plans differ).
  const seen = new Set<string>();
  for (const m of out) {
    if (seen.has(m.id) && m.group) m.id = `${slug(m.group.label)}-${m.id}`;
    seen.add(m.id);
  }
  return out;
}

/** Choose `model` in the picker; resolves true once the picker shows it. */
export async function selectModel(page: Page, model: ModelInfo): Promise<boolean> {
  if ((await currentModelLabel(page)) === model.label) return true;
  await openPicker(page);
  try {
    let item;
    if (model.group) {
      await page.locator(`${SEL.modelSubmenu}[data-testid="${model.group.testId}"]`).hover({ timeout: 3_000 });
      item = page
        .locator(`${SEL.openMenu} [role=menuitemradio][data-testid="${model.testId}"]`)
        .filter({ hasText: new RegExp(`^\\s*${model.label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`) });
    } else {
      item = page.locator(`${SEL.modelRadio}[data-testid="${model.testId}"]`);
    }
    await item.first().click({ timeout: 3_000 });
  } catch {
    // item not offered (plan changed?) or the menu moved; reported below
  } finally {
    await page.waitForTimeout(300);
    await closeMenus(page);
  }
  return (await currentModelLabel(page)) === model.label;
}
