import { expect, test } from "bun:test";
import extension, { clip } from "../src/pi-extension.js";

type Sent = { content: string; options: { triggerTurn?: boolean; deliverAs?: string } };

/** Just enough of pi's ExtensionAPI to load the extension and drive its tools. */
function fakePi() {
  const tools = new Map<string, any>();
  const handlers = new Map<string, () => void>();
  const sent: Sent[] = [];
  const providers: string[] = [];
  extension({
    registerProvider: (name: string) => providers.push(name),
    registerTool: (t: any) => tools.set(t.name, t),
    sendMessage: (m: { content: string }, options: Sent["options"]) => sent.push({ content: m.content, options }),
    on: (event: string, fn: () => void) => handlers.set(event, fn),
  });
  const run = async (name: string, params: object) =>
    (await tools.get(name).execute("call", params, undefined, undefined, { cwd: process.cwd() })).content[0].text as string;
  const until = async (ok: () => boolean) => {
    for (let i = 0; i < 100 && !ok(); i++) await Bun.sleep(50);
    expect(ok()).toBe(true);
  };
  return { tools, handlers, sent, providers, run, until };
}

test("registers background tools, and the provider only when launch hands one over", () => {
  const { tools, providers } = fakePi();
  expect([...tools.keys()]).toEqual(["background_start", "background_stop", "background_list"]);
  expect(providers).toEqual([]);
  process.env.CORTANA_PI_PROVIDER = JSON.stringify({ name: "cortana" });
  try {
    expect(fakePi().providers).toEqual(["cortana"]);
  } finally {
    delete process.env.CORTANA_PI_PROVIDER;
  }
});

test("a job's output wakes the agent as one message, then its exit does", async () => {
  const { sent, run, until } = fakePi();
  expect(await run("background_start", { command: "echo one && echo two" })).toContain("Started background job 1");
  await until(() => sent.length === 2);
  expect(sent[0]!.content).toContain("one\ntwo");
  expect(sent[1]!.content).toMatch(/job 1 exited with 0/);
  for (const s of sent) expect(s.options).toEqual({ triggerTurn: true, deliverAs: "followUp" });
});

test('wake "exit" sends only the exit, with the last output', async () => {
  const { sent, run, until } = fakePi();
  await run("background_start", { command: "echo done", wake: "exit" });
  await until(() => sent.length === 1);
  await Bun.sleep(1_200); // past the debounce: no separate output message
  expect(sent).toHaveLength(1);
  expect(sent[0]!.content).toContain("exited with 0");
  expect(sent[0]!.content).toContain("Last output:\ndone");
});

test("stopping a job ends it without an exit wake; list shows it", async () => {
  const { sent, run, handlers } = fakePi();
  await run("background_start", { command: "sleep 30" });
  expect(await run("background_list", {})).toContain("1. `sleep 30` - running");
  expect(await run("background_stop", { id: 1 })).toBe("Stopped background job 1.");
  await Bun.sleep(500);
  expect(sent).toEqual([]);
  expect(handlers.has("session_shutdown")).toBe(true);
});

test("clip keeps the latest lines and says how many it dropped", () => {
  const lines = Array.from({ length: 70 }, (_, i) => `line ${i}`);
  const out = clip(lines);
  expect(out.startsWith("[10 earlier line(s) left out]\nline 10")).toBe(true);
  expect(out.endsWith("line 69")).toBe(true);
});
