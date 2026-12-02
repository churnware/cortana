import { expect, test } from "bun:test";
import { clipMiddle, renderPrompt, renderTool } from "../src/core/prompt.ts";
import type { ChatRequest } from "../src/core/types.ts";

const base: ChatRequest = {
  model: "cortana",
  system: "Be terse.",
  toolChoice: "auto",
  tools: [
    {
      name: "Read",
      description: "Reads a file.",
      parameters: {
        type: "object",
        properties: {
          file_path: { type: "string", description: "Absolute path" },
          limit: { type: "number" },
          mode: { enum: ["a", "b"] },
          opts: { type: "object", properties: { deep: { type: "boolean" } }, required: ["deep"] },
        },
        required: ["file_path"],
      },
    },
  ],
  messages: [
    { role: "user", content: "Read a.ts" },
    { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "Read", arguments: { file_path: "a.ts" } }] },
    { role: "tool", toolCallId: "c1", toolName: "Read", content: "export {}" },
  ],
};

test("renders protocol, tools, system, transcript and tail", () => {
  const p = renderPrompt(base);
  expect(p).toContain("How to ask me to run something");
  expect(p).toContain("- file_path: string — Absolute path");
  expect(p).toContain("- limit?: number");
  expect(p).toContain('- mode?: "a" | "b"');
  expect(p).toContain("- opts?: { deep: boolean }");
  expect(p).toContain("Be terse.");
  expect(p).toContain('```tool_call\n{"name":"Read","arguments":{"file_path":"a.ts"}}\n```');
  expect(p).toContain("[RESULT of Read, id c1]\nexport {}\n[END RESULT]");
  expect(p).toContain("## Your turn");
});

test("toolChoice none drops the protocol", () => {
  expect(renderPrompt({ ...base, toolChoice: "none" })).not.toContain("How to ask me to run something");
});

test("required tool choice is stated", () => {
  expect(renderPrompt({ ...base, toolChoice: { name: "Read" } })).toContain("block for `Read`");
});

test("description clipped to budget", () => {
  const t = renderTool({ name: "X", description: "a".repeat(1000) }, 50);
  expect(t.split("\n")[1]!.length).toBe(50);
});

test("old messages elided when over budget, first and recent kept", () => {
  const messages = Array.from({ length: 30 }, (_, i) =>
    i % 2 ? { role: "assistant" as const, content: `msg${i} ` + "x".repeat(500) } : { role: "user" as const, content: `msg${i} ` + "x".repeat(500) },
  );
  const p = renderPrompt({ ...base, messages }, { maxChars: 8_000, recentTurns: 4 });
  expect(p).toContain("msg0 ");
  expect(p).toContain("msg29 ");
  expect(p).toContain("earlier message(s) omitted");
  expect(p).not.toContain("msg5 ");
});

test("clipMiddle keeps head and tail", () => {
  const s = clipMiddle("a".repeat(100) + "b".repeat(100), 50);
  expect(s.startsWith("aaa")).toBe(true);
  expect(s.endsWith("bbb")).toBe(true);
  expect(s).toContain("chars omitted");
});

test("consecutive user messages are merged into one turn", () => {
  const p = renderPrompt({
    ...base,
    messages: [
      { role: "user", content: "What is the version?" },
      { role: "user", content: "# Environment\ncwd: /x" },
    ],
  });
  expect(p).toContain("[ME]\nWhat is the version?\n\n# Environment\ncwd: /x");
  expect(p.match(/\[ME\]/g)).toHaveLength(1);
});
