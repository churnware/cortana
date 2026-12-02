/** Terminal presentation: Cortana-themed banner and terse status lines. */

const color = process.stdout.isTTY && !process.env.NO_COLOR;

type RGB = [number, number, number];
const CYAN: RGB = [94, 234, 255];
const BLUE: RGB = [64, 140, 255];
const VIOLET: RGB = [170, 110, 255];

const fg = ([r, g, b]: RGB) => (color ? `\x1b[38;2;${r};${g};${b}m` : "");
const RESET = color ? "\x1b[0m" : "";
const DIM = color ? "\x1b[2m" : "";
const BOLD = color ? "\x1b[1m" : "";

export const paint = {
  cyan: (s: string) => fg(CYAN) + s + RESET,
  blue: (s: string) => fg(BLUE) + s + RESET,
  violet: (s: string) => fg(VIOLET) + s + RESET,
  dim: (s: string) => DIM + s + RESET,
  bold: (s: string) => BOLD + s + RESET,
  red: (s: string) => fg([255, 110, 130]) + s + RESET,
  amber: (s: string) => fg([255, 200, 90]) + s + RESET,
};

const WORDMARK = [
  " ██████╗ ██████╗ ██████╗ ████████╗ █████╗ ███╗   ██╗ █████╗ ",
  "██╔════╝██╔═══██╗██╔══██╗╚══██╔══╝██╔══██╗████╗  ██║██╔══██╗",
  "██║     ██║   ██║██████╔╝   ██║   ███████║██╔██╗ ██║███████║",
  "██║     ██║   ██║██╔══██╗   ██║   ██╔══██║██║╚██╗██║██╔══██║",
  "╚██████╗╚██████╔╝██║  ██║   ██║   ██║  ██║██║ ╚████║██║  ██║",
  " ╚═════╝ ╚═════╝ ╚═╝  ╚═╝   ╚═╝   ╚═╝  ╚═╝╚═╝  ╚═══╝╚═╝  ╚═╝",
];

function lerp(a: RGB, b: RGB, t: number): RGB {
  return [0, 1, 2].map((i) => Math.round(a[i]! + (b[i]! - a[i]!) * t)) as RGB;
}

/** Diagonal cyan → blue → violet gradient across the wordmark. */
function gradient(lines: string[]): string {
  if (!color) return lines.join("\n");
  const w = Math.max(...lines.map((l) => l.length));
  return lines
    .map((line, row) =>
      [...line]
        .map((ch, col) => {
          if (ch === " ") return ch;
          const t = Math.min(1, (col + row * 2) / (w + lines.length * 2));
          const c = t < 0.5 ? lerp(CYAN, BLUE, t * 2) : lerp(BLUE, VIOLET, (t - 0.5) * 2);
          return fg(c) + ch;
        })
        .join("") + RESET,
    )
    .join("\n");
}

export function banner(subtitle?: string): void {
  const rule = paint.dim("─".repeat(61));
  const tag = `${paint.cyan("◢◤")} ${paint.dim("copilot chat")} ${paint.blue("⟶")} ${paint.dim("agent gateway")}`;
  console.log("\n" + gradient(WORDMARK));
  console.log(rule);
  console.log(` ${tag}${subtitle ? `   ${paint.violet(subtitle)}` : ""}\n`);
}

const time = () => paint.dim(new Date().toTimeString().slice(0, 8));

export const say = {
  info: (msg: string) => console.log(`${paint.cyan("◆")} ${msg}`),
  ok: (msg: string) => console.log(`${paint.cyan("✓")} ${msg}`),
  warn: (msg: string) => console.log(`${paint.amber("▲")} ${msg}`),
  error: (msg: string) => console.error(`${paint.red("✕")} ${msg}`),
  kv: (k: string, v: string) => console.log(`  ${paint.dim(k.padEnd(10))} ${v}`),
  /** Timestamped activity line for the request log. */
  log: (msg: string) => console.log(`${time()} ${paint.blue("◇")} ${msg}`),
};
