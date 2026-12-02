/**
 * Renders the README assets into media/: the logo (SVG, from the same pixel font as the CLI
 * banner) and terminal screenshots of each command (PNG, via Playwright).
 *   bun run scripts/screenshots.ts
 *
 * `help` is captured from the real CLI. The other scenes replay the CLI's own output helpers
 * with fixed sample data, so no Copilot session is needed and no local paths leak into images.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";

process.env.FORCE_COLOR = "1";
const ui = await import("../src/ui.ts");
const { banner, paint, say, wordmarkPixels, ramp, holo } = ui;
const { CHANNEL } = await import("../src/browser/context.ts");

const ROOT = join(import.meta.dir, "..");
const OUT = join(ROOT, "media");
mkdirSync(OUT, { recursive: true });

// ── logo ────────────────────────────────────────────────────────────────────────────────────
/** `shade` < 1 darkens the gradient for light backgrounds. */
function logo(shade = 1): string {
  const px = wordmarkPixels();
  const s = 12; // pixel size
  const w = px[0]!.length * s;
  const h = px.length * s;
  const hex = (c: number[]) => "#" + c.map((v) => Math.round(v * shade).toString(16).padStart(2, "0")).join("");
  // One flat fill per pixel row: the same stepped, scanlined bands as the terminal banner.
  const rows = px.map((row, y) => {
    const rects = row.flatMap((on, x) => (on ? [`<rect x="${x * s}" y="${y * s}" width="${s}" height="${s}"/>`] : []));
    return `<g fill="${hex(holo(y, px.length))}">${rects.join("")}</g>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-12 -12 ${w + 24} ${h + 24}" width="${w + 24}" height="${h + 24}" role="img" aria-label="cortana">
  <defs>
    <filter id="glow" x="-10%" y="-30%" width="120%" height="160%"><feGaussianBlur stdDeviation="6"/></filter>
  </defs>
  <g opacity="${shade < 1 ? 0.25 : 0.45}" filter="url(#glow)">${rows.join("")}</g>
  <g shape-rendering="crispEdges">${rows.join("")}</g>
</svg>
`;
}
writeFileSync(join(OUT, "logo.svg"), logo());
writeFileSync(join(OUT, "logo-light.svg"), logo(0.78));

/** Thin pixel-dash divider in the same gradient. */
function divider(): string {
  const n = 120;
  const cells = Array.from({ length: n }, (_, i) => {
    const t = i / (n - 1);
    const fade = Math.sin(Math.PI * t);
    const c = ramp(t).join(",");
    return `<rect x="${i * 8}" y="0" width="5" height="4" fill="rgb(${c})" opacity="${(0.15 + 0.85 * fade).toFixed(2)}"/>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n * 8 - 3} 4" width="${n * 8 - 3}" height="4" shape-rendering="crispEdges">${cells.join("")}</svg>
`;
}
writeFileSync(join(OUT, "divider.svg"), divider());

// ── scenes ──────────────────────────────────────────────────────────────────────────────────
let clock = new Date("2026-12-02T14:07:31").getTime();
Date.prototype.toTimeString = function () {
  clock += 1000 + ((clock / 1000) % 7) * 900;
  return new Date(clock).toISOString().slice(11, 19) + " GMT";
};

function capture(fn: () => void): string {
  const out: string[] = [];
  const [log, err] = [console.log, console.error];
  console.log = console.error = (...a: unknown[]) => void out.push(a.join(" "));
  try {
    fn();
  } finally {
    [console.log, console.error] = [log, err];
  }
  return out.join("\n");
}

const dim = (m: string) => say.log(paint.dim(m));

const help = Bun.spawnSync(["bun", "run", join(ROOT, "src/index.ts"), "help"], {
  env: { ...process.env, FORCE_COLOR: "1" },
}).stdout.toString();

const scenes: Record<string, { cmd: string; text: string }> = {
  help: { cmd: "cortana help", text: help },
  login: {
    cmd: "cortana login",
    text: capture(() => {
      banner("login");
      say.info("Sign in in the browser window. It closes on its own once Copilot loads.");
      say.ok(`Signed in. Session saved to ${paint.dim("~/.cortana")}`);
    }),
  },
  doctor: {
    cmd: "cortana doctor",
    text: capture(() => {
      banner("doctor");
      for (const k of ["signed in", "chat composer", "file upload"]) say.ok(`${k.padEnd(14)} ${paint.slate("ok")}`);
      console.log();
      say.ok(paint.bold("Ready"));
    }),
  },
  serve: {
    cmd: "cortana serve",
    text: capture(() => {
      const base = "http://127.0.0.1:4141";
      banner("serve");
      say.ok(`Online at ${paint.cyan(base)}`);
      say.kv("anthropic", `${base}/v1/messages`);
      say.kv("openai", `${base}/v1/chat/completions`);
      console.log();
      say.info(paint.slate("Waiting for requests. Ctrl+C to stop."));
      console.log();
      say.log("→ anthropic ?beta=true");
      dim("new chat #1");
      dim("sent 21,804 chars");
      dim("reply 1,126 chars in 11.4s");
      say.log("→ anthropic ?beta=true");
      dim("continuing chat #1 (+1 message(s))");
      dim("sent 3,912 chars");
      dim("reply 688 chars in 7.9s");
      say.log("→ openai");
      dim("new chat #2");
      dim("sent 9,447 chars");
      dim("reply 2,301 chars in 14.2s");
    }),
  },
};

// ── ANSI → HTML ─────────────────────────────────────────────────────────────────────────────
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function ansiToHtml(src: string): string {
  let fg = "";
  let bg = "";
  let dimOn = false;
  let bold = false;
  let html = "";
  for (const part of src.replace(/\r/g, "").split(/(\x1b\[[0-9;]*m)/)) {
    const m = part.match(/^\x1b\[([0-9;]*)m$/);
    if (!m) {
      if (!part) continue;
      const style = [fg && `color:${fg}`, dimOn && "opacity:.55", bold && "font-weight:700"].filter(Boolean).join(";");
      // Half blocks become painted cells so the wordmark has no font seams.
      const back = bg || "transparent";
      const BG: Record<string, string> = { "█": "C 50%,C 50%", "▀": `C 50%,${back} 50%`, "▄": `${back} 50%,C 50%` };
      const body = [...part]
        .map((ch) =>
          BG[ch] && fg
            ? `<i class="px" style="background:linear-gradient(${BG[ch]!.replace(/C/g, fg)})"></i>`
            : esc(ch),
        )
        .join("");
      html += style ? `<span style="${style}">${body}</span>` : body;
      continue;
    }
    const codes = (m[1] || "0").split(";").map(Number);
    for (let i = 0; i < codes.length; i++) {
      const c = codes[i]!;
      if (c === 0) [fg, bg, dimOn, bold] = ["", "", false, false];
      else if (c === 1) bold = true;
      else if (c === 2) dimOn = true;
      else if (c === 49) bg = "";
      else if ((c === 38 || c === 48) && codes[i + 1] === 2) {
        const rgb = `rgb(${codes[i + 2]},${codes[i + 3]},${codes[i + 4]})`;
        if (c === 38) fg = rgb;
        else bg = rgb;
        i += 4;
      }
    }
  }
  return html;
}

function page(cmd: string, body: string): string {
  return `<!doctype html><meta charset="utf-8"><style>
  body { margin: 0; background: transparent; }
  .frame { display: inline-block; padding: 8px 24px 40px; }
  .win { min-width: 640px; border-radius: 12px; overflow: hidden;
         background: #0d1117; border: 1px solid #263042; box-shadow: 0 18px 48px rgba(10,14,30,.45); }
  .bar { display: flex; align-items: center; gap: 8px; padding: 12px 16px; background: #141a24; border-bottom: 1px solid #1f2735; }
  .dot { width: 12px; height: 12px; border-radius: 50%; }
  .title { flex: 1; text-align: center; margin-right: 60px; color: #7d879c; font: 13px "Cascadia Mono", Consolas, monospace; }
  pre { margin: 0; padding: 14px 22px 22px 8px; color: #d6deeb; font: 15px/1.0 "Cascadia Mono", Consolas, monospace; }
  pre .l { display: block; height: 19px; line-height: 19px; white-space: pre; }
  .px { display: inline-block; width: calc(1ch + 1px); margin-right: -1px; height: 19px; vertical-align: top; }
</style>
<div class="frame"><div class="win">
  <div class="bar"><span class="dot" style="background:#ff5f57"></span><span class="dot" style="background:#febc2e"></span><span class="dot" style="background:#28c840"></span><span class="title">${esc(cmd)}</span></div>
  <pre>${ansiToHtml(`${paint.slate("$")} ${cmd}\n` + body.replace(/\n+$/, ""))
    .split("\n")
    .map((l) => `<span class="l">${l || " "}</span>`)
    .join("")}</pre>
</div></div>`;
}

// ── render ──────────────────────────────────────────────────────────────────────────────────
const browser = await chromium.launch({ channel: CHANNEL === "chromium" ? undefined : CHANNEL });
const tab = await browser.newPage({ deviceScaleFactor: 2, viewport: { width: 1000, height: 600 } });
for (const [name, s] of Object.entries(scenes)) {
  await tab.setContent(page(s.cmd, s.text));
  await tab.locator(".frame").screenshot({ path: join(OUT, `${name}.png`), omitBackground: true });
  console.log(`media/${name}.png`);
}
await browser.close();
console.log("media/logo.svg, media/logo-light.svg, media/divider.svg");
