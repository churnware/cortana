import type { BrowserContext, Page } from "playwright";
import type { ChatBackend, ChatHandle } from "../core/types.ts";
import { CHAT_URL, LoginRequiredError, firstPage, isLoginUrl, launch, saveCookies } from "./context.ts";
import { SEL } from "./selectors.ts";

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

  /** Serialize chats: one Copilot tab generates one reply at a time. */
  withChat<T>(fn: (chat: ChatHandle) => Promise<T>, signal?: AbortSignal): Promise<T> {
    const run = async () => {
      signal?.throwIfAborted();
      await this.openChat();
      return fn({ send: (prompt, o) => this.send(prompt, { ...o, signal: o?.signal ?? signal }) });
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }

  /** Navigate to a fresh conversation and wait until the composer is usable. */
  private async openChat(): Promise<void> {
    const page = this.page!;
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

  private async send(prompt: string, o: { onText?: (t: string) => void; signal?: AbortSignal }): Promise<string> {
    const page = this.page!;
    const before = await page.locator(SEL.copyResponse).count();
    const t0 = Date.now();

    if (prompt.length > (this.opts.inlineLimit ?? Infinity)) await this.attach(prompt);
    else await this.type(prompt);
    await this.submit();
    this.log(`sent ${prompt.length.toLocaleString()} chars`);

    const timeout = this.opts.replyTimeoutMs ?? 5 * 60_000;
    let stableSince = 0;
    let lastText = "";
    while (true) {
      if (o.signal?.aborted) {
        await page.locator(SEL.stopButton).first().click({ timeout: 2_000 }).catch(() => {});
        throw o.signal.reason ?? new DOMException("aborted", "AbortError");
      }
      if (Date.now() - t0 > timeout) throw new Error(`Copilot reply timed out after ${timeout / 1000}s`);
      if (isLoginUrl(page.url())) throw new LoginRequiredError();

      const done =
        (await page.locator(SEL.copyResponse).count()) > before && (await page.locator(SEL.loading).count()) === 0;
      const text = await page.locator(SEL.lastReply).last().innerText({ timeout: 500 }).catch(() => lastText);
      if (text !== lastText) {
        lastText = text;
        stableSince = Date.now();
      }
      if (done && Date.now() - stableSince > 600) break;
      await page.waitForTimeout(300);
    }

    const markdown = (await this.copyLastReply()) ?? lastText;
    this.log(`reply ${markdown.length.toLocaleString()} chars in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    o.onText?.(markdown);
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
      name: "conversation.md",
      mimeType: "text/markdown",
      buffer: Buffer.from(prompt, "utf8"),
    });
    await page.waitForTimeout(3_000);
    await this.type(
      "The attached file conversation.md contains your full instructions, the tool protocol and the conversation. " +
        "Read all of it and respond exactly as it specifies.",
    );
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
