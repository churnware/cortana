import { homedir } from "node:os";
import { join } from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright";

export const HOME = process.env.CORTANA_HOME ?? join(homedir(), ".cortana");
export const PROFILE_DIR = join(HOME, "profile");
export const CHAT_URL = process.env.CORTANA_URL ?? "https://copilot.cloud.microsoft/chat";
/** "msedge" (default, uses installed Edge), "chrome", or "chromium" (Playwright's bundled build). */
export const CHANNEL = process.env.CORTANA_CHANNEL ?? "msedge";

export async function launch(opts: { headless: boolean }): Promise<BrowserContext> {
  return chromium.launchPersistentContext(PROFILE_DIR, {
    channel: CHANNEL === "chromium" ? undefined : CHANNEL,
    headless: opts.headless,
    viewport: { width: 1280, height: 900 },
    args: ["--disable-blink-features=AutomationControlled"],
    permissions: ["clipboard-read", "clipboard-write"],
  });
}

export function isLoginUrl(url: string): boolean {
  return /login\.(microsoftonline|live|microsoft)\.com|login\.windows\.net|\/oauth2\//i.test(url);
}

export async function firstPage(ctx: BrowserContext): Promise<Page> {
  return ctx.pages()[0] ?? (await ctx.newPage());
}

export class LoginRequiredError extends Error {
  constructor() {
    super("Not signed in to Copilot. Run `cortana login` first.");
  }
}
