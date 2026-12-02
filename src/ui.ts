/** Terminal presentation: Cortana-themed banner and terse status lines. */
import { VERSION, knownUpdate } from "./version.ts";

const color = !process.env.NO_COLOR && (process.stdout.isTTY || !!process.env.FORCE_COLOR);

export type RGB = [number, number, number];
export const CYAN: RGB = [94, 234, 255];
export const BLUE: RGB = [64, 140, 255];
export const VIOLET: RGB = [170, 110, 255];
const MINT: RGB = [110, 240, 180];
const RED: RGB = [255, 110, 130];
const AMBER: RGB = [255, 200, 90];
const SLATE: RGB = [120, 132, 158];

const fg = ([r, g, b]: RGB) => (color ? `\x1b[38;2;${r};${g};${b}m` : "");
const RESET = color ? "\x1b[0m" : "";
const DIM = color ? "\x1b[2m" : "";
const BOLD = color ? "\x1b[1m" : "";

export const paint = {
  cyan: (s: string) => fg(CYAN) + s + RESET,
  blue: (s: string) => fg(BLUE) + s + RESET,
  violet: (s: string) => fg(VIOLET) + s + RESET,
  mint: (s: string) => fg(MINT) + s + RESET,
  slate: (s: string) => fg(SLATE) + s + RESET,
  dim: (s: string) => DIM + s + RESET,
  bold: (s: string) => BOLD + s + RESET,
  red: (s: string) => fg(RED) + s + RESET,
  amber: (s: string) => fg(AMBER) + s + RESET,
};

/** 6×8 pixel glyphs; rendered two pixel rows per line with half blocks. */
const GLYPHS: Record<string, string[]> = {
  C: [".#####", "##....", "##....", "##....", "##....", "##....", "##....", ".#####"],
  O: [".####.", "##..##", "##..##", "##..##", "##..##", "##..##", "##..##", ".####."],
  R: ["#####.", "##..##", "##..##", "#####.", "##.##.", "##..##", "##..##", "##..##"],
  T: ["######", "..##..", "..##..", "..##..", "..##..", "..##..", "..##..", "..##.."],
  A: [".####.", "##..##", "##..##", "##..##", "######", "##..##", "##..##", "##..##"],
  N: ["##..##", "###.##", "######", "##.###", "##..##", "##..##", "##..##", "##..##"],
};

/** The wordmark as a pixel grid (true = lit), shared with the README logo generator. */
export function wordmarkPixels(word = "CORTANA", gap = 2): boolean[][] {
  const rows = GLYPHS.C!.length;
  return Array.from({ length: rows }, (_, y) =>
    [...word]
      .map((ch) => GLYPHS[ch]![y]!)
      .join(".".repeat(gap))
      .split("")
      .map((c) => c === "#"),
  );
}

function lerp(a: RGB, b: RGB, t: number): RGB {
  return [0, 1, 2].map((i) => Math.round(a[i]! + (b[i]! - a[i]!) * t)) as RGB;
}

/** Cyan → blue → violet, t in [0, 1]. */
export function ramp(t: number): RGB {
  return t < 0.5 ? lerp(CYAN, BLUE, t * 2) : lerp(BLUE, VIOLET, (t - 0.5) * 2);
}

const MARGIN = "  ";

/** Wordmark lines: half-block pixels with a horizontal gradient. */
function wordmark(): string[] {
  const px = wordmarkPixels();
  if (px.length % 2) px.push(px[0]!.map(() => false));
  const w = px[0]!.length;
  const lines: string[] = [];
  for (let y = 0; y < px.length; y += 2) {
    let line = "";
    for (let x = 0; x < w; x++) {
      const top = px[y]![x]!;
      const bot = px[y + 1]![x]!;
      const ch = top && bot ? "█" : top ? "▀" : bot ? "▄" : " ";
      line += ch === " " ? ch : fg(ramp(x / (w - 1))) + ch;
    }
    lines.push(MARGIN + line + RESET);
  }
  return lines;
}

export const WIDTH = wordmarkPixels()[0]!.length;

/** Visible length, ignoring ANSI escapes. */
export const vlen = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "").length;

export function banner(subtitle?: string): void {
  const left = `${paint.cyan("▌")} ${paint.slate("copilot chat")} ${paint.blue("→")} ${paint.slate("agent gateway")}`;
  const right = [subtitle && paint.violet(subtitle), paint.dim(`v${VERSION}`)].filter(Boolean).join(paint.dim("  ·  "));
  const pad = Math.max(2, WIDTH - vlen(left) - vlen(right));
  console.log();
  for (const l of wordmark()) console.log(l);
  console.log();
  console.log(MARGIN + left + " ".repeat(pad) + right);
  console.log(MARGIN + paint.dim("─".repeat(WIDTH)));
  console.log();
  const update = subtitle !== "update" && knownUpdate();
  if (update) {
    say.info(`${paint.mint(update)} is available ${paint.dim(`(you have v${VERSION})`)}. Run ${paint.cyan("cortana update")}.`);
    console.log();
  }
}

const time = () => paint.dim(new Date().toTimeString().slice(0, 8));

export const say = {
  info: (msg: string) => console.log(`${MARGIN}${paint.cyan("◆")} ${msg}`),
  ok: (msg: string) => console.log(`${MARGIN}${paint.mint("●")} ${msg}`),
  warn: (msg: string) => console.log(`${MARGIN}${paint.amber("▲")} ${msg}`),
  error: (msg: string) => console.error(`${MARGIN}${paint.red("■")} ${msg}`),
  kv: (k: string, v: string) => console.log(`${MARGIN}  ${paint.slate(k.padEnd(10))} ${v}`),
  /** Section heading, e.g. in help output. */
  head: (title: string) => console.log(`${MARGIN}${paint.bold(paint.blue(title))}`),
  /** Timestamped activity line for the request log. */
  log: (msg: string) => console.log(`${MARGIN}${time()} ${paint.blue("│")} ${msg}`),
};

/** Map one keypress to a Y/n answer; undefined = ignore the key. Enter takes the default. */
export function confirmKey(key: string, def: boolean): boolean | undefined {
  if (key === "y" || key === "Y") return true;
  if (key === "n" || key === "N" || key === "\x1b") return false;
  if (key === "\r" || key === "\n") return def;
  return undefined;
}

/** Ask a yes/no question answered with a single key (no Enter). Non-interactive terminals answer no. */
export async function confirm(question: string, def = true): Promise<boolean> {
  const stdin = process.stdin;
  if (!stdin.isTTY) return false;
  process.stdout.write(`${MARGIN}${question} ${paint.dim(def ? "[Y/n]" : "[y/N]")} `);
  stdin.setRawMode(true);
  stdin.resume();
  const yes = await new Promise<boolean>((resolve) => {
    const done = () => {
      stdin.off("data", onKey);
      stdin.setRawMode(false);
      stdin.pause();
    };
    const onKey = (buf: Buffer) => {
      const key = buf.toString();
      if (key === "\x03") {
        done();
        process.stdout.write("\n");
        process.exit(130);
      }
      const answer = confirmKey(key, def);
      if (answer === undefined) return;
      done();
      resolve(answer);
    };
    stdin.on("data", onKey);
  });
  console.log(yes ? paint.mint("yes") : paint.dim("no"));
  return yes;
}
