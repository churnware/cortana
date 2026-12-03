import { describe, expect, test } from "bun:test";
import { createEngine } from "../src/core/engine.ts";
import type { ChatRequest, Completion, Message } from "../src/core/types.ts";
import { BUSY, LIMIT, MockBackend } from "./mock.ts";
import { CopilotBusyError, CopilotModelLimitError } from "../src/core/types.ts";

const req: ChatRequest = {
  model: "m",
  system: "sys",
  toolChoice: "auto",
  messages: [{ role: "user", content: "hi" }],
  tools: [{ name: "Bash", parameters: { type: "object", properties: { command: { type: "string" } } } }],
};

const call = (cmd: string) => `Running it.\n\`\`\`tool_call\n{"name":"Bash","arguments":{"command":"${cmd}"}}\n\`\`\``;

test("emits prose only and returns tool calls", async () => {
  const b = new MockBackend([call("ls")]);
  let streamed = "";
  const c = await createEngine(b).complete(req, { onText: (d) => (streamed += d) });
  expect(streamed).toBe("Running it.");
  expect(c.stopReason).toBe("tool_use");
  expect(c.toolCalls[0]!.arguments).toEqual({ command: "ls" });
});

test("plain answer is emitted in full", async () => {
  const b = new MockBackend(["Hello there, ``friend``"]);
  let streamed = "";
  const c = await createEngine(b).complete(req, { onText: (d) => (streamed += d) });
  expect(streamed).toBe("Hello there, ``friend``");
  expect(c.stopReason).toBe("end_turn");
});

test("one repair turn in the same chat", async () => {
  const b = new MockBackend(['```tool_call\n{"name":"bash!","arguments":{}}\n```', call("pwd")]);
  const c = await createEngine(b).complete(req);
  expect(b.chats).toHaveLength(1);
  expect(b.prompts[1]).toContain("unknown tool");
  expect(c.toolCalls[0]!.arguments).toEqual({ command: "pwd" });
});

test("a truncated unfenced call is repaired rather than ending the turn", async () => {
  const b = new MockBackend(['Scaffolding now.\n\n{"name":"bash","arguments":{"command":"ls","timeout":60}', call("ls")]);
  const c = await createEngine(b).complete(req);
  expect(b.prompts[1]).toContain("unbalanced");
  expect(c.text).toBe("Scaffolding now.");
  expect(c.stopReason).toBe("tool_use");
  expect(c.toolCalls[0]!.arguments).toEqual({ command: "ls" });
});

test("a call that stays truncated after repair ends the turn with a visible reason, never empty", async () => {
  // pi session 2026-12-03: no prose before the cut-off call, repair cut off too → empty reply.
  const cut = '{"name":"bash","arguments":{"command":"python - <<\'PY\'\\nprint(1)';
  const b = new MockBackend([cut, cut]);
  const c = await createEngine(b).complete(req);
  expect(b.prompts[1]).toContain("smaller steps");
  expect(c.stopReason).toBe("end_turn");
  expect(c.toolCalls).toEqual([]);
  expect(c.text).toContain("[cortana]");
  expect(c.text).toContain("unbalanced");
});

test("an empty reply is asked again in the same chat", async () => {
  const b = new MockBackend(["  ", "Listener is running; nothing else to do."]);
  const c = await createEngine(b).complete(req);
  expect(b.chats).toHaveLength(1);
  expect(b.prompts[1]).toContain("came through empty");
  expect(c.text).toBe("Listener is running; nothing else to do.");
  expect(c.stopReason).toBe("end_turn");
});

test("a busy Copilot is retried in a fresh chat", async () => {
  const b = new MockBackend([BUSY, "Done."]);
  const c = await createEngine(b, { busyRetryMs: [0] }).complete(req);
  expect(c.text).toBe("Done.");
  expect(b.chats.map((x) => x.fresh)).toEqual([true, true]);
  expect(b.prompts[1]).toBe(b.prompts[0]!);
});

test("a busy Copilot fails fast once retries run out", async () => {
  const b = new MockBackend([BUSY, BUSY]);
  await expect(createEngine(b, { busyRetryMs: [0] }).complete(req)).rejects.toBeInstanceOf(CopilotBusyError);
});

test("a used-up model is retried once, right away, in a fresh chat", async () => {
  const b = new MockBackend([LIMIT, "Done."]);
  const c = await createEngine(b, { busyRetryMs: [] }).complete(req);
  expect(c.text).toBe("Done.");
  expect(b.chats.map((x) => x.fresh)).toEqual([true, true]);
});

test("a used-up model fails if the retry hits the limit too", async () => {
  const b = new MockBackend([LIMIT, LIMIT]);
  await expect(createEngine(b, { busyRetryMs: [0] }).complete(req)).rejects.toBeInstanceOf(CopilotModelLimitError);
});

test("a used-up model and a busy Copilot each get their own retries", async () => {
  const b = new MockBackend([LIMIT, BUSY, "Done."]);
  const c = await createEngine(b, { busyRetryMs: [0] }).complete(req);
  expect(c.text).toBe("Done.");
  expect(b.chats).toHaveLength(3);
});

describe("chat continuation", () => {
  /** What a harness sends next: history + our reply (as it echoes it back) + new messages. */
  const next = (prev: ChatRequest, reply: Completion, ...more: Message[]): ChatRequest => ({
    ...prev,
    messages: [...prev.messages, { role: "assistant", content: reply.text, toolCalls: reply.toolCalls }, ...more],
  });
  const result = (c: Completion, content: string): Message => ({
    role: "tool",
    toolCallId: c.toolCalls[0]!.id,
    toolName: "Bash",
    content,
  });

  test("follow-up sends only the new messages into the same chat", async () => {
    const b = new MockBackend([call("ls"), call("cat a"), "Done."]);
    const e = createEngine(b);
    const r1 = await e.complete(req);
    const req2 = next(req, r1, result(r1, "a.ts\nb.ts"));
    const r2 = await e.complete(req2);
    const r3 = await e.complete(next(req2, r2, result(r2, "export {}")));

    expect(b.chats.map((c) => c.fresh)).toEqual([true, false, false]);
    expect(new Set(b.chats.map((c) => c.id)).size).toBe(1);
    expect(b.prompts[0]).toContain("How to ask me to run something");
    expect(b.prompts[1]).not.toContain("How to ask me to run something");
    expect(b.prompts[1]).not.toContain("[ME]\nhi");
    expect(b.prompts[1]).toStartWith(`[RESULT of Bash, id ${r1.toolCalls[0]!.id}]\na.ts\nb.ts\n[END RESULT]`);
    expect(b.prompts[1]).toContain("## Your turn");
    expect(b.prompts[2]).toContain("export {}");
    expect(r3.text).toBe("Done.");
  });

  test("a new user message after a final answer continues too", async () => {
    const b = new MockBackend(["Hello!", "Sure."]);
    const e = createEngine(b);
    const r1 = await e.complete(req);
    await e.complete(next(req, r1, { role: "user", content: "and now?" }));
    expect(b.chats[1]!.fresh).toBe(false);
    expect(b.prompts[1]).toStartWith("[ME]\nand now?");
  });

  test("edited history, changed tools or system start a fresh chat", async () => {
    const b = new MockBackend(Array(4).fill(call("ls")));
    const e = createEngine(b);
    const r1 = await e.complete(req);
    const edited = next(req, r1, result(r1, "x"));
    edited.messages[0] = { role: "user", content: "hi (edited)" };
    await e.complete(edited);
    expect(b.chats[1]!.fresh).toBe(true);

    const r3 = await e.complete(req);
    await e.complete({ ...next(req, r3, result(r3, "x")), system: "other" });
    expect(b.chats[3]!.fresh).toBe(true);
    expect(b.prompts[3]).toContain("How to ask me to run something");
  });

  test("history echoed back with different text spacing or re-serialized args still matches", async () => {
    const b = new MockBackend([call("ls"), "ok"]);
    const e = createEngine(b);
    const r1 = await e.complete(req);
    const echoed: Completion = {
      ...r1,
      text: `  ${r1.text}\n`,
      toolCalls: r1.toolCalls.map((c) => ({ ...c, arguments: JSON.parse(JSON.stringify(c.arguments)) })),
    };
    await e.complete(next(req, echoed, result(r1, "x")));
    expect(b.chats[1]!.fresh).toBe(false);
  });

  test("a side request in between (title, approval) doesn't end the continuation", async () => {
    const b = new MockBackend([call("ls"), "Approve", "Done."]);
    const e = createEngine(b);
    const r1 = await e.complete(req);
    await e.complete({ ...req, system: "Judge this tool call.", tools: [], messages: [{ role: "user", content: "ls?" }] });
    await e.complete(next(req, r1, result(r1, "a.ts")));
    expect(b.chats.map((c) => c.fresh)).toEqual([true, true, false]);
    expect(b.chats[2]!.id).toBe(b.chats[0]!.id);
    expect(b.prompts[2]).not.toContain("How to ask me to run something");
  });

  test("falls back to the full prompt when the tab moved on", async () => {
    const b = new MockBackend([call("ls"), "ok"]);
    const e = createEngine(b);
    const r1 = await e.complete(req);
    b.disturb();
    await e.complete(next(req, r1, result(r1, "x")));
    expect(b.chats[1]!.fresh).toBe(true);
    expect(b.prompts[1]).toContain("How to ask me to run something");
    expect(b.prompts[1]).toContain("[ME]\nhi");
  });

  test("after a failed turn the next request starts fresh", async () => {
    const b = new MockBackend([call("ls")]);
    const e = createEngine(b);
    const r1 = await e.complete(req);
    const req2 = next(req, r1, result(r1, "x"));
    await expect(e.complete(req2)).rejects.toThrow("no reply left");
    b.replies.push("ok");
    await e.complete(req2);
    expect(b.chats[2]!.fresh).toBe(true);
  });

  test("chat budget forces a fresh chat; 0 disables reuse", async () => {
    const b = new MockBackend([call("ls"), "ok"]);
    const e = createEngine(b, { chatBudget: 100 });
    const r1 = await e.complete(req);
    await e.complete(next(req, r1, result(r1, "x")));
    expect(b.chats[1]!.fresh).toBe(true);

    const b0 = new MockBackend([call("ls"), "ok"]);
    const e0 = createEngine(b0, { chatBudget: 0 });
    const s1 = await e0.complete(req);
    await e0.complete(next(req, s1, result(s1, "x")));
    expect(b0.chats[1]!.fresh).toBe(true);
  });
});
