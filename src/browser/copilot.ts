import type { BrowserContext, Page } from "playwright";
import type { ChatBackend, ChatHandle, WithChatOptions } from "../core/types.ts";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CHAT_URL, HOME, LoginRequiredError, firstPage, isLoginUrl, launch, saveCookies } from "./context.ts";
import { SEL } from "./selectors.ts";

const DEBUG = !!process.env.CORTANA_DEBUG;

export interface DriverOptions {
  headless: boolean;
  /** Prompts longer than this are uploaded as a file instead of pasted. */
  inlineLimit?: number;
  /** Max time to wait for one reply. */
  replyTimeoutMs?: number;
  log?: (msg: string) => void;
}

/**
 * Captures what Copilot's own "Copy" buttons write, without touching the OS clipboard.
 * This yields the reply as raw markdown, with code fences and their language tags intact.
 */
function clipboardTrap() {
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
  document.addEventListener(
    "copy",
    (e) => {
      const t = e.clipboardData?.getData("text/plain");
      if (t) w.__cortanaClip.push(t);
    },
    true,
  );
}

export class CopilotDriver implements ChatBackend {
  private ctx?: BrowserContext;
  private page?: Page;
  private queue: Promise<unknown> = Promise.resolve();
  private log: (m: string) => void;
  /** The chat currently open in the tab; id 0 means none that can be resumed. */
  private chat = { id: 0, url: "" };
  private chatSeq = 0;

  constructor(private opts: DriverOptions) {
    this.log = opts.log ?? (() => {});
  }

  async start(): Promise<void> {
    this.ctx = await launch({ headless: this.opts.headless });
    await this.ctx.addInitScript(clipboardTrap);
    this.page = await firstPage(this.ctx);
    await this.openChat();
    await saveCookies(this.ctx);
  }

  async stop(): Promise<void> {
    if (!this.ctx) return;
    await saveCookies(this.ctx).catch(() => {});
    await this.ctx.close();
    this.ctx = undefined;
  }

  /**
   * Run `fn` against a chat, one at a time (a Copilot tab generates one reply at a time).
   * Continues the current chat when `resume` names it and it is still usable; otherwise opens a new one.
   */
  withChat<T>(fn: (chat: ChatHandle) => Promise<T>, opts: WithChatOptions = {}): Promise<T> {
    const run = async () => {
      opts.signal?.throwIfAborted();
      const fresh = !(opts.resume && opts.resume === this.chat.id && (await this.chatUsable()));
      if (fresh) {
        await this.openChat();
        this.chat = { id: ++this.chatSeq, url: "" };
      }
      const id = this.chat.id;
      try {
        return await fn({ id, fresh, send: (prompt, o) => this.send(prompt, o?.signal ?? opts.signal) });
      } catch (e) {
        this.chat = { id: 0, url: "" }; // unknown state: never resume it
        throw e;
      }
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }

  /** The tab still shows the chat we left (not navigated, signed in, composer ready). */
  private async chatUsable(): Promise<boolean> {
    const page = this.page!;
    if (isLoginUrl(page.url()) || (this.chat.url && page.url() !== this.chat.url)) return false;
    return page.locator(SEL.composer).isVisible().catch(() => false);
  }

  /** Navigate to a fresh conversation and wait until the composer is usable. */
  private async openChat(): Promise<void> {
    const page = this.page!;
    this.chat = { id: 0, url: "" };
    await page.goto(CHAT_URL, { waitUntil: "domcontentloaded" });
    const composer = page.locator(SEL.composer);
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      if (isLoginUrl(page.url())) throw new LoginRequiredError();
      if (await composer.isVisible().catch(() => false)) return;
      await page.waitForTimeout(250);
    }
    throw new Error("Copilot composer did not appear (UI changed? run `cortana doctor`)");
  }

  private async send(prompt: string, signal?: AbortSignal): Promise<string> {
    const page = this.page!;
    const before = await page.locator(SEL.copyResponse).count();
    // In a continued chat the previous reply is still on screen; it must not count as the new one.
    const prevText = before ? await page.locator(SEL.lastReply).last().innerText({ timeout: 1_000 }).catch(() => "") : "";
    const t0 = Date.now();

    if (prompt.length > (this.opts.inlineLimit ?? Infinity)) await this.attach(prompt);
    else await this.type(prompt);
    await this.submit();
    this.log(`sent ${prompt.length.toLocaleString()} chars`);

    const timeout = this.opts.replyTimeoutMs ?? 5 * 60_000;
    let lastDebug = 0;
    let sawStop = false;
    let stableSince = 0;
    let lastText = "";
    while (true) {
      if (signal?.aborted) {
        await page.locator(SEL.stopButton).first().click({ timeout: 2_000 }).catch(() => {});
        throw signal.reason ?? new DOMException("aborted", "AbortError");
      }
      if (Date.now() - t0 > timeout) {
        const shot = join(HOME, "timeout.png");
        await page.screenshot({ path: shot }).catch(() => {});
        throw new Error(`Copilot reply timed out after ${timeout / 1000}s (screenshot: ${shot})`);
      }
      if (DEBUG && Date.now() - lastDebug > 5_000) {
        lastDebug = Date.now();
        const counts = await Promise.all(
          [SEL.copyResponse, SEL.loading, SEL.lastReply, SEL.stopButton].map((s) => page.locator(s).count()),
        );
        this.log(`debug copy=${counts[0]}(before ${before}) loading=${counts[1]} reply=${counts[2]} stop=${counts[3]} text=${lastText.length}`);
        await page.screenshot({ path: join(HOME, "debug.png") }).catch(() => {});
      }
      if (isLoginUrl(page.url())) throw new LoginRequiredError();

      const text = await page.locator(SEL.lastReply).last().innerText({ timeout: 500 }).catch(() => lastText);
      if (text !== lastText) {
        lastText = text;
        stableSince = Date.now();
      }
      const stopping = (await page.locator(SEL.stopButton).count()) > 0;
      if (stopping) sawStop = true;
      const copied = (await page.locator(SEL.copyResponse).count()) > before;
      const stable = Date.now() - stableSince;
      // Normal replies get a Copy button; refusals and errors don't, so also accept
      // "generation stopped and the text has settled".
      if (copied && !stopping && stable > 600) break;
      if (!stopping && sawStop && text && text !== prevText && stable > 4_000) break;
      await page.waitForTimeout(300);
    }

    const hasCopy = (await page.locator(SEL.copyResponse).count()) > before;
    const markdown = (hasCopy ? await this.copyLastReply() : null) ?? lastText;
    if (!hasCopy) {
      this.log(`no copy button; using page text (refusal?): ${lastText.slice(0, 80)}`);
      this.chat = { id: 0, url: "" }; // a refused chat may not accept further messages
    } else {
      this.chat.url = page.url();
    }
    if (DEBUG) {
      const dir = join(HOME, "debug");
      mkdirSync(dir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      writeFileSync(join(dir, `${stamp}-prompt.md`), prompt);
      writeFileSync(join(dir, `${stamp}-reply.md`), markdown);
    }
    this.log(`reply ${markdown.length.toLocaleString()} chars in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    if (this.ctx) await saveCookies(this.ctx).catch(() => {});
    return markdown;
  }

  private async type(text: string): Promise<void> {
    const composer = this.page!.locator(SEL.composer);
    await composer.click();
    await composer.fill(text);
  }

  private async submit(): Promise<void> {
    const page = this.page!;
    const send = page.locator(SEL.sendButton).first();
    if (await send.isVisible().catch(() => false)) {
      await send.click();
    } else {
      await page.locator(SEL.composer).press("Enter");
    }
    // Confirm the composer emptied; otherwise the message did not go out.
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const left = await page.locator(SEL.composer).innerText().catch(() => "");
      if (!left.trim()) return;
      await page.waitForTimeout(200);
    }
    const labels = await page
      .locator("button[aria-label]:visible")
      .evaluateAll((bs) => bs.map((b) => b.getAttribute("aria-label")).slice(-12));
    throw new Error(`Message stayed in the Copilot composer (send failed). Visible buttons: ${labels.join(" | ")}`);
  }

  /** Upload long prompts as a markdown file and send a short pointer message. */
  private async attach(prompt: string): Promise<void> {
    const page = this.page!;
    await page.locator(SEL.fileInput).setInputFiles({
      name: "message.md",
      mimeType: "text/markdown",
      buffer: Buffer.from(prompt, "utf8"),
    });
    await page.waitForTimeout(3_000);
    await this.type("My message was too long to paste, so it's in the attached message.md. Please read all of it and reply to it.");
  }

  private async copyLastReply(): Promise<string | null> {
    const page = this.page!;
    const n = await page.evaluate(() => (window as unknown as { __cortanaClip: string[] }).__cortanaClip.length);
    await page.locator(SEL.copyResponse).last().click({ timeout: 3_000 }).catch(() => {});
    for (let i = 0; i < 20; i++) {
      const got = await page.evaluate(
        (k) => (window as unknown as { __cortanaClip: string[] }).__cortanaClip[k] ?? null,
        n,
      );
      if (got !== null) return got;
      await page.waitForTimeout(100);
    }
    return null;
  }

  /** Health check for `cortana doctor`. */
  async check(): Promise<Record<string, boolean>> {
    await this.openChat();
    const page = this.page!;
    const out: Record<string, boolean> = { signedIn: !isLoginUrl(page.url()) };
    for (const [k, s] of Object.entries({ composer: SEL.composer, fileInput: SEL.fileInput })) {
      out[k] = (await page.locator(s).count()) > 0;
    }
    return out;
  }
}
