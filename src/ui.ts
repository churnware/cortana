/** Terminal presentation: Cortana-themed banner and terse status lines. */
import { VERSION, knownUpdate } from "./version.ts";

const color = !process.env.NO_COLOR && (process.stdout.isTTY || !!process.env.FORCE_COLOR);

export type RGB = [number, number, number];
export const CYAN: RGB = [128, 214, 255];
export const BLUE: RGB = [66, 148, 252];
export const VIOLET: RGB = [140, 120, 255];
const MINT: RGB = [120, 236, 220];
const RED: RGB = [255, 110, 140];
const AMBER: RGB = [255, 204, 120];
const SLATE: RGB = [112, 128, 160];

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

/**
 * Hologram bands, top → bottom: an ice-white highlight cooling through cyan and blue into a
 * deep indigo base. One flat band per pixel row, so the gradient steps rather than blends.
 */
const BANDS: RGB[] = [
  [236, 250, 255],
  [184, 236, 255],
  [128, 214, 255],
  [88, 184, 255],
  [66, 148, 252],
  [58, 114, 236],
  [62, 86, 210],
  [80, 66, 186],
];
/** Every other pixel row is dimmed to this fraction: a projector's scanlines. */
const SCANLINE = 0.8;

/** Band colour at t in [0, 1] (0 = top), quantised to the nearest band. */
export function ramp(t: number): RGB {
  return BANDS[Math.min(BANDS.length - 1, Math.max(0, Math.floor(t * BANDS.length)))]!;
}

/** Colour of pixel row `y` out of `rows`: its band, darkened on scanline rows. */
export function holo(y: number, rows: number): RGB {
  const c = ramp(y / rows);
  return y % 2 ? (c.map((v) => Math.round(v * SCANLINE)) as RGB) : c;
}

const bg = ([r, g, b]: RGB) => (color ? `\x1b[48;2;${r};${g};${b}m` : "");
const BG_RESET = color ? "\x1b[49m" : "";

const MARGIN = "  ";

/**
 * Wordmark lines: two pixel rows per text line. A full cell is drawn as an upper half block
 * whose foreground and background carry the two rows' bands, so every pixel row keeps its
 * own step of the vertical gradient.
 */
function wordmark(): string[] {
  const px = wordmarkPixels();
  if (px.length % 2) px.push(px[0]!.map(() => false));
  const rows = px.length;
  const w = px[0]!.length;
  const lines: string[] = [];
  for (let y = 0; y < rows; y += 2) {
    const [ct, cb] = [holo(y, rows), holo(y + 1, rows)];
    let line = "";
    for (let x = 0; x < w; x++) {
      const top = px[y]![x]!;
      const bot = px[y + 1]![x]!;
      if (top && bot) line += color ? fg(ct) + bg(cb) + "▀" + BG_RESET : "█";
      else if (top) line += fg(ct) + "▀";
      else if (bot) line += fg(cb) + "▄";
      else line += " ";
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
  console.log(MARGIN + fg(BANDS[BANDS.length - 1]!) + DIM + "─".repeat(WIDTH) + RESET);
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
