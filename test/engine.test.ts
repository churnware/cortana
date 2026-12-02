import { expect, test } from "bun:test";
import { complete } from "../src/core/engine.ts";
import type { ChatRequest } from "../src/core/types.ts";
import { MockBackend } from "./mock.ts";

const req: ChatRequest = {
  model: "m",
  system: "",
  toolChoice: "auto",
  messages: [{ role: "user", content: "hi" }],
  tools: [{ name: "Bash", parameters: { type: "object", properties: { command: { type: "string" } } } }],
};

test("emits prose only and returns tool calls", async () => {
  const b = new MockBackend(['Running it.\n```tool_call\n{"name":"Bash","arguments":{"command":"ls"}}\n```']);
  let streamed = "";
  const c = await complete(req, b, { onText: (d) => (streamed += d) });
  expect(streamed).toBe("Running it.");
  expect(c.stopReason).toBe("tool_use");
  expect(c.toolCalls[0]!.arguments).toEqual({ command: "ls" });
});

test("plain answer is emitted in full", async () => {
  const b = new MockBackend(["Hello there, ``friend``"]);
  let streamed = "";
  const c = await complete(req, b, { onText: (d) => (streamed += d) });
  expect(streamed).toBe("Hello there, ``friend``");
  expect(c.stopReason).toBe("end_turn");
});

test("one repair turn in the same chat", async () => {
  const b = new MockBackend([
    '```tool_call\n{"name":"bash!","arguments":{}}\n```',
    '```tool_call\n{"name":"Bash","arguments":{"command":"pwd"}}\n```',
  ]);
  const c = await complete(req, b);
  expect(b.chats).toBe(1);
  expect(b.prompts[1]).toContain("unknown tool");
  expect(c.toolCalls[0]!.arguments).toEqual({ command: "pwd" });
});
