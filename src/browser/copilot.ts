import type { BrowserContext, Page } from "playwright";
import type { ModelInfo } from "../core/models.ts";
import type { Attachment, ChatBackend, ChatHandle, WithChatOptions } from "../core/types.ts";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CHAT_URL, HOME, LoginRequiredError, firstPage, isLoginUrl, launch, saveCookies } from "./context.ts";
import { currentModelLabel, discoverModels, selectModel } from "./models.ts";
import { COPILOT_UPLOAD_PATH, MODEL_LIMIT, SEL, SERVICE_ERROR, splitModelLimit } from "./selectors.ts";
import { CopilotBusyError, CopilotModelLimitError } from "../core/types.ts";

const DEBUG = !!process.env.CORTANA_DEBUG;

export interface DriverOptions {
  headless: boolean;
  /** Prompts longer than this are uploaded as a file instead of pasted. */
  inlineLimit?: number;
  /** Max time to wait for one reply. */
  replyTimeoutMs?: number;
  /**
   * OneDrive folder that uploaded documents are filed under, one subfolder per harness session.
   * Empty string keeps Copilot's own uploads folder.
   */
  uploadDir?: string;
  log?: (msg: string) => void;
  /**
   * Desired state of Copilot's Work IQ switch (grounding in mail, files, meetings); undefined leaves
   * it alone. Copilot remembers it, so it is set at start-up and re-checked in each new chat.
   */
  workIq?: boolean;
  /** Called with the model picker's choices once they have been read at start-up. */
  onModels?: (models: ModelInfo[]) => void;
}

/** A OneDrive-safe folder name. */
function folderName(s: string): string {
  return s.replace(/["*:<>?/\\|#%]+/g, "-").replace(/^[\s.]+|[\s.]+$/g, "").slice(0, 100) || "session";
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|svg)$/i;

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
  private chat = { id: 0, url: "", model: "" };
  private catalog: ModelInfo[] = [];
  private chatSeq = 0;
  /** Earlier chats that can be reopened by URL, so a side request in between doesn't cost a resend. */
  private saved = new Map<number, { url: string; model: string }>();
  /** Session subfolder for uploads; requests without a harness session share one per run. */
  private readonly runFolder = `cortana-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}`;
  private uploadFolder = this.runFolder;
  /** Models whose daily allowance Copilot said is used up, with when to try them again. */
  private exhausted = new Map<string, number>();

  constructor(private opts: DriverOptions) {
    this.log = opts.log ?? (() => {});
  }

  async start(): Promise<void> {
    this.ctx = await launch({ headless: this.opts.headless });
    await this.ctx.addInitScript(clipboardTrap);
    const dir = this.opts.uploadDir?.split(/[\\/]+/).filter(Boolean).map(folderName) ?? [];
    if (dir.length) {
      // Copilot uploads documents through Graph by path; point that path at our folder instead.
      await this.ctx.route(
        (url) => url.pathname.includes(COPILOT_UPLOAD_PATH),
        (route) => {
          const target = [...dir, folderName(this.uploadFolder)].map(encodeURIComponent).join("/");
          const url = route.request().url().replace(COPILOT_UPLOAD_PATH, `/me/drive/root:/${target}/`);
          const file = decodeURIComponent(url.split(`${target}/`)[1]?.split(":")[0] ?? "");
          this.log(`filing ${file} in OneDrive/${[...dir, folderName(this.uploadFolder)].join("/")}`);
          return route.continue({ url });
        },
      );
    }
    this.page = await firstPage(this.ctx);
    await this.openChat();
    await this.setWorkIq(5_000);
    try {
      this.catalog = await discoverModels(this.page);
    } catch (e) {
      this.log(`could not read the model picker: ${(e as Error).message}`);
    }
    if (this.catalog.length) this.opts.onModels?.(this.catalog);
    else this.log("no model picker found; using Copilot's default model");
    await saveCookies(this.ctx);
  }

  models(): ModelInfo[] {
    return this.catalog;
  }

  async stop(): Promise<void> {
    if (!this.ctx) return;
    await saveCookies(this.ctx).catch(() => {});
    await this.ctx.close();
    this.ctx = undefined;
  }

  /**
   * Run `fn` against a chat, one at a time (a Copilot tab generates one reply at a time).
   * Continues the chat `resume` names when it is still usable (reopening it by URL if another chat
   * took the tab since); otherwise opens a new one.
   */
  withChat<T>(fn: (chat: ChatHandle) => Promise<T>, opts: WithChatOptions = {}): Promise<T> {
    const run = async () => {
      opts.signal?.throwIfAborted();
      const model = opts.model?.id ?? "";
      const fresh = !(opts.resume && (await this.resume(opts.resume, model)));
      if (fresh) {
        await this.openChat();
        await this.setWorkIq(0);
        if (opts.model && this.spent(opts.model.id)) this.log(`${opts.model.label} is used up for today; using Copilot's Auto`);
        else if (opts.model) await this.pickModel(opts.model);
        this.chat = { id: ++this.chatSeq, url: "", model };
      }
      const id = this.chat.id;
      this.uploadFolder = opts.session ?? this.runFolder;
      try {
        return await fn({
          id,
          fresh,
          send: (prompt, o) => this.send(prompt, o?.signal ?? opts.signal, o?.attachments ?? []),
        });
      } catch (e) {
        this.saved.delete(id);
        this.chat = { id: 0, url: "", model: "" }; // unknown state: never resume it
        throw e;
      }
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }

  /** Make chat `id` the open one: it already is, or it is reopened from its saved URL. */
  private async resume(id: number, model: string): Promise<boolean> {
    if (this.chat.id === id) return this.chat.model === model && this.chatUsable();
    const saved = this.saved.get(id);
    // Only a URL of its own can bring a conversation back; the bare chat page opens a new one.
    if (!saved || saved.model !== model || !saved.url || saved.url.replace(/\/+$/, "") === CHAT_URL.replace(/\/+$/, "")) return false;
    const page = this.page!;
    try {
      await page.goto(saved.url, { waitUntil: "domcontentloaded" });
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline) {
        if (isLoginUrl(page.url())) throw new LoginRequiredError();
        const ready =
          (await page.locator(SEL.composer).isVisible().catch(() => false)) &&
          (await page.locator(SEL.copyResponse).count()) > 0;
        if (ready) {
          this.chat = { id, ...saved, url: page.url() };
          this.log(`reopened chat #${id}`);
          return true;
        }
        await page.waitForTimeout(250);
      }
    } catch (e) {
      if (e instanceof LoginRequiredError) throw e;
    }
    this.saved.delete(id);
    this.log(`could not reopen chat #${id}; starting a new one`);
    return false;
  }

  /** The tab still shows the chat we left (not navigated, signed in, composer ready). */
  private async chatUsable(): Promise<boolean> {
    const page = this.page!;
    if (isLoginUrl(page.url()) || (this.chat.url && page.url() !== this.chat.url)) return false;
    return page.locator(SEL.composer).isVisible().catch(() => false);
  }

  /** Flip Work IQ to the wanted state, waiting up to `waitMs` for the switch to render. */
  private async setWorkIq(waitMs: number): Promise<void> {
    const want = this.opts.workIq;
    if (want === undefined) return;
    const sw = this.page!.locator(SEL.workIqSwitch).first();
    if (waitMs) await sw.waitFor({ timeout: waitMs }).catch(() => {});
    if (!(await sw.count())) return;
    if ((await sw.getAttribute("aria-checked")) === String(want)) return;
    await sw.click({ timeout: 3_000 }).catch(() => {});
    await this.page!.waitForTimeout(300);
    const now = await sw.getAttribute("aria-checked").catch(() => null);
    this.log(now === String(want) ? `Work IQ ${want ? "on" : "off"}` : "could not switch Work IQ");
  }

  /** Copilot said this model's daily allowance is used up, and "tomorrow" has not come yet. */
  private spent(model: string): boolean {
    const until = this.exhausted.get(model);
    if (until === undefined) return false;
    if (Date.now() < until) return true;
    this.exhausted.delete(model);
    return false;
  }

  /** Remember the open chat's model as used up until the next local midnight (then simply try again). */
  private markSpent(name: string): void {
    const model = this.chat.model;
    if (!model || this.exhausted.has(model)) return;
    const midnight = new Date();
    midnight.setHours(24, 0, 0, 0);
    this.exhausted.set(model, midnight.getTime());
    this.log(`Copilot says today's ${name} allowance is used up; using Auto until tomorrow`);
  }

  /** Choose the model for the chat just opened. Copilot resets the picker to Auto in every new chat. */
  private async pickModel(model: ModelInfo): Promise<void> {
    if (await selectModel(this.page!, model)) {
      this.log(`model ${model.label}`);
      return;
    }
    // Keep going on whatever is selected rather than failing the turn.
    const now = await currentModelLabel(this.page!).catch(() => undefined);
    this.log(`could not select ${model.label} in Copilot's model picker; using ${now ?? "its default"}`);
  }

  /** Navigate to a fresh conversation and wait until the composer is usable. */
  private async openChat(): Promise<void> {
    const page = this.page!;
    this.chat = { id: 0, url: "", model: "" };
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

  private async send(prompt: string, signal?: AbortSignal, attachments: Attachment[] = []): Promise<string> {
    const page = this.page!;
    const before = await page.locator(SEL.copyResponse).count();
    // In a continued chat the previous reply is still on screen; it must not count as the new one.
    const prevText = before ? await page.locator(SEL.lastReply).last().innerText({ timeout: 1_000 }).catch(() => "") : "";
    const noticesBefore = await this.notices();
    const t0 = Date.now();

    const files = attachments.map((a) => ({ name: a.name, mimeType: a.mimeType, buffer: Buffer.from(a.data) }));
    const tooLong = prompt.length > (this.opts.inlineLimit ?? Infinity);
    if (tooLong) files.push({ name: "message.md", mimeType: "text/markdown", buffer: Buffer.from(prompt, "utf8") });
    if (files.length) await this.upload(files);
    await this.type(
      tooLong
        ? "My message was too long to paste, so it's in the attached message.md. Please read all of it and reply to it."
        : prompt,
    );
    await this.submit();
    this.log(`sent ${prompt.length.toLocaleString()} chars`);

    const timeout = this.opts.replyTimeoutMs ?? 5 * 60_000;
    let lastDebug = 0;
    let sawStop = false;
    let stableSince = 0;
    let lastText = "";
    /** When Copilot's "you've used today's <model> access" notice appeared, if it did. */
    let limitAt = 0;
    let limitName = "";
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
      // "We're currently experiencing high traffic": no reply is coming, so don't wait out the timeout.
      const notices = await this.notices();
      if (!stopping && (!text || text === prevText) && notices.busy > noticesBefore.busy) {
        const shot = join(HOME, "busy.png");
        await page.screenshot({ path: shot }).catch(() => {});
        this.log(`Copilot reported high traffic (screenshot: ${shot})`);
        this.chat = { id: 0, url: "", model: "" };
        throw new CopilotBusyError();
      }
      // "You've used today's <model> access. You are now using Auto.": Auto may still answer, so
      // keep waiting a little; if nothing comes, fail so the turn is retried on Auto.
      if (notices.limit > noticesBefore.limit && !limitAt) {
        limitAt = Date.now();
        limitName = notices.model || "the chosen model";
        this.markSpent(limitName);
      }
      if (limitAt && !stopping && (!text || text === prevText) && Date.now() - limitAt > 10_000) {
        const shot = join(HOME, "model-limit.png");
        await page.screenshot({ path: shot }).catch(() => {});
        this.log(`no reply after the model-limit notice (screenshot: ${shot})`);
        throw new CopilotModelLimitError(limitName);
      }
      const copied = (await page.locator(SEL.copyResponse).count()) > before;
      const stable = Date.now() - stableSince;
      // Normal replies get a Copy button; refusals and errors don't, so also accept
      // "generation stopped and the text has settled".
      if (copied && !stopping && stable > 600) break;
      if (!stopping && sawStop && text && text !== prevText && stable > 4_000) break;
      await page.waitForTimeout(300);
    }

    const hasCopy = (await page.locator(SEL.copyResponse).count()) > before;
    let markdown = (hasCopy ? await this.copyLastReply() : null) ?? lastText;
    // The notice can also land in the reply itself, alone or ahead of Auto's answer.
    const limit = splitModelLimit(markdown);
    if (limit) {
      this.markSpent(limit.model);
      if (!limit.rest) throw new CopilotModelLimitError(limit.model);
      markdown = limit.rest;
    }
    if (!hasCopy) {
      this.log(`no copy button; using page text (refusal?): ${lastText.slice(0, 80)}`);
      this.saved.delete(this.chat.id);
      this.chat = { id: 0, url: "", model: "" }; // a refused chat may not accept further messages
    } else {
      this.chat.url = page.url();
      this.saved.delete(this.chat.id);
      this.saved.set(this.chat.id, { url: this.chat.url, model: this.chat.model });
      if (this.saved.size > 8) this.saved.delete(this.saved.keys().next().value!);
    }
    if (DEBUG) {
      const dir = join(HOME, "debug");
      mkdirSync(dir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      writeFileSync(join(dir, `${stamp}-prompt.md`), prompt);
      writeFileSync(join(dir, `${stamp}-reply.md`), markdown);
      for (const a of attachments) writeFileSync(join(dir, `${stamp}-file-${a.name}`), a.data);
    }
    this.log(`reply ${markdown.length.toLocaleString()} chars in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    if (this.ctx) await saveCookies(this.ctx).catch(() => {});
    return markdown;
  }

  /**
   * Copilot's status bubbles on the page (outside replies and the composer): "high traffic" ones,
   * and "you've used today's <model> access" ones with the model the last of those names.
   */
  private notices(): Promise<{ busy: number; limit: number; model: string }> {
    return this.page!.evaluate(
      ({ busySrc, limitSrc, flags, skip }) => {
        const busyRe = new RegExp(busySrc, flags);
        const limitRe = new RegExp(limitSrc, flags);
        const limits = new Set<Element>();
        let busy = 0;
        let model = "";
        const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        for (let t = walk.nextNode(); t; t = walk.nextNode()) {
          const v = t.nodeValue?.trim();
          if (!v || v.length >= 200 || t.parentElement?.closest(skip)) continue;
          if (busyRe.test(v)) busy++;
          // The model name may be in its own element (bold), so look a few levels up for the sentence.
          let el = t.parentElement;
          for (let up = 0; el && up < 3; up++, el = el.parentElement) {
            const s = el.textContent?.trim() ?? "";
            if (s.length > 300) break;
            const m = limitRe.exec(s);
            if (m) {
              limits.add(el);
              model = m[1]!.trim();
              break;
            }
          }
        }
        return { busy, limit: limits.size, model };
      },
      { busySrc: SERVICE_ERROR.source, limitSrc: MODEL_LIMIT.source, flags: "i", skip: `${SEL.replyMarkdown}, ${SEL.composer}` },
    ).catch(() => ({ busy: 0, limit: 0, model: "" }));
  }

  private async type(text: string): Promise<void> {
    const composer = this.page!.locator(SEL.composer);
    await composer.click();
    await composer.fill(text);
  }

  private async submit(): Promise<void> {
    const page = this.page!;
    const generating = async () =>
      (await page.locator(SEL.stopButton).count().catch(() => 0)) > 0 ||
      (await page.locator(SEL.loading).count().catch(() => 0)) > 0;
    // A finished chat shows no Stop button; if one is already up, it can't confirm this send.
    const wasGenerating = await generating();
    const send = page.locator(SEL.sendButton).first();
    if (await send.isVisible().catch(() => false)) {
      await send.click();
    } else {
      await page.locator(SEL.composer).press("Enter");
    }
    // Confirm the message went out: the composer emptied, or Copilot started answering. Copilot
    // sometimes leaves the text in the composer even though it sent it (seen Dec 2026 with a
    // message holding URLs); treating that as a failed send threw away a reply that was underway.
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const left = await page.locator(SEL.composer).innerText().catch(() => "");
      if (!left.trim()) return;
      if (!wasGenerating && (await generating())) {
        this.log("composer kept the text but Copilot is answering; treating the message as sent");
        await page.locator(SEL.composer).fill("").catch(() => {});
        return;
      }
      await page.waitForTimeout(200);
    }
    const labels = await page
      .locator("button[aria-label]:visible")
      .evaluateAll((bs) => bs.map((b) => b.getAttribute("aria-label")).slice(-12));
    throw new Error(`Message stayed in the Copilot composer (send failed). Visible buttons: ${labels.join(" | ")}`);
  }

  /**
   * Attach files in the composer and wait until each is ready: images are ready once their chip
   * shows; documents once OneDrive has them (the chip id turns into an "SPO_" item id).
   */
  private async upload(files: { name: string; mimeType: string; buffer: Buffer }[]): Promise<void> {
    const page = this.page!;
    await page.locator(SEL.fileInput).setInputFiles(files);
    const chips = page.locator(SEL.attachmentChip);
    const deadline = Date.now() + 90_000;
    let pending = files.map((f) => f.name);
    while (Date.now() < deadline) {
      const ready = await chips
        .evaluateAll((els) => els.map((e) => ({ name: e.getAttribute("aria-label") ?? "", id: e.id })))
        .catch(() => []);
      pending = files
        .map((f) => f.name)
        .filter((n) => !ready.some((c) => c.name === n && (IMAGE_EXT.test(n) || c.id.startsWith("SPO_"))));
      if (!pending.length) {
        this.log(`uploaded ${files.length} file(s)`);
        return;
      }
      await page.waitForTimeout(400);
    }
    // Chips exist but never got an id we recognise: the UI may have changed. Send anyway.
    this.log(`upload not confirmed for ${pending.join(", ")}; sending anyway`);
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
    // Parts of the composer render a moment after it appears.
    for (const [k, s] of Object.entries({ composer: SEL.composer, fileInput: SEL.fileInput, modelPicker: SEL.modelPicker })) {
      out[k] = await page
        .locator(s)
        .first()
        .waitFor({ state: "attached", timeout: 10_000 })
        .then(() => true, () => false);
    }
    return out;
  }
}
