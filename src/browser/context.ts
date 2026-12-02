import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright";

export const HOME = process.env.CORTANA_HOME ?? join(homedir(), ".cortana");
export const PROFILE_DIR = join(HOME, "profile");
export const CHAT_URL = process.env.CORTANA_URL ?? "https://copilot.cloud.microsoft/chat";
/** "msedge" (default, uses installed Edge), "chrome", or "chromium" (Playwright's bundled build). */
export const CHANNEL = process.env.CORTANA_CHANNEL ?? "msedge";

/**
 * Microsoft keeps the sign-in in session cookies, which Chromium drops when the browser closes.
 * We snapshot every cookie to disk and restore them on launch so sign-in survives restarts.
 */
const COOKIE_FILE = join(HOME, "cookies.json");

/**
 * A second browser on the same profile hands off to the running one and exits, which Playwright
 * only reports as "Target page, context or browser has been closed". Detect it up front instead.
 */
function profileInUse(): boolean {
  if (process.platform === "win32") {
    // Chromium holds `lockfile` open exclusively while the profile is in use.
    try {
      closeSync(openSync(join(PROFILE_DIR, "lockfile"), "r+"));
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === "EBUSY";
    }
    return false;
  }
  // POSIX: SingletonLock is a symlink to "<host>-<pid>".
  try {
    const pid = Number(readlinkSync(join(PROFILE_DIR, "SingletonLock")).split("-").pop());
    if (!pid) return false;
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export class ProfileInUseError extends Error {
  constructor() {
    super(
      `The browser profile ${PROFILE_DIR} is already in use - another cortana (serve, launch or login) ` +
        "is probably running. Stop it first (`cortana stop`, or Ctrl+C in its terminal).",
    );
  }
}

export async function launch(opts: { headless: boolean }): Promise<BrowserContext> {
  if (profileInUse()) throw new ProfileInUseError();
  const ctx = await chromium.launchPersistentContext(PROFILE_DIR, {
    channel: CHANNEL === "chromium" ? undefined : CHANNEL,
    headless: opts.headless,
    viewport: { width: 1280, height: 900 },
    args: ["--disable-blink-features=AutomationControlled"],
  });
  if (existsSync(COOKIE_FILE)) {
    try {
      await ctx.addCookies(JSON.parse(readFileSync(COOKIE_FILE, "utf8")));
    } catch {
      // stale or malformed snapshot; a fresh login will overwrite it
    }
  }
  return ctx;
}

export async function saveCookies(ctx: BrowserContext): Promise<void> {
  mkdirSync(HOME, { recursive: true });
  writeFileSync(COOKIE_FILE, JSON.stringify(await ctx.cookies()), { mode: 0o600 });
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
