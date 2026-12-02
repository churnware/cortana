/**
 * Measures how much of a long inline message Copilot actually sees.
 *   bun run scripts/limit.ts 20000 40000 ...
 */
import { CopilotDriver } from "../src/browser/copilot.ts";

const sizes = process.argv.slice(2).map(Number);
const d = new CopilotDriver({ headless: true, inlineLimit: Infinity, log: console.log });
await d.start();
for (const n of sizes) {
  const lines: string[] = [];
  for (let i = 0; lines.join("\n").length < n; i++) lines.push(`Line ${i}: the quick brown fox jumps over the lazy dog.`);
  const msg =
    "Below is a numbered list of lines.\n\n" +
    lines.join("\n") +
    "\n\nQuestion: what is the number of the LAST line above, and what is the codeword in this sentence: PELICAN-77? Answer briefly.";
  const reply = await d.withChat((c) => c.send(msg));
  console.log(`size ${msg.length} (last line ${lines.length - 1}) -> ${reply.replace(/\s+/g, " ").slice(0, 160)}`);
}
await d.stop();
