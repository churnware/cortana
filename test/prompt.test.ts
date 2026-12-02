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
  expect(p).toContain("TOOL PROTOCOL");
  expect(p).toContain("- file_path: string — Absolute path");
  expect(p).toContain("- limit?: number");
  expect(p).toContain('- mode?: "a" | "b"');
  expect(p).toContain("- opts?: { deep: boolean }");
  expect(p).toContain("Be terse.");
  expect(p).toContain('```tool_call\n{"name":"Read","arguments":{"file_path":"a.ts"}}\n```');
  expect(p).toContain("[TOOL_RESULT id=c1 name=Read]\nexport {}\n[/TOOL_RESULT]");
  expect(p.trimEnd().endsWith("===== END YOUR TURN =====")).toBe(true);
});

test("toolChoice none drops the protocol", () => {
  expect(renderPrompt({ ...base, toolChoice: "none" })).not.toContain("TOOL PROTOCOL");
});

test("required tool choice is stated", () => {
  expect(renderPrompt({ ...base, toolChoice: { name: "Read" } })).toContain("MUST call the tool `Read`");
});

test("description clipped to budget", () => {
  const t = renderTool({ name: "X", description: "a".repeat(1000) }, 50);
  expect(t.split("\n")[1]!.length).toBe(50);
});

test("old messages elided when over budget, first and recent kept", () => {
  const messages = Array.from({ length: 30 }, (_, i) => ({ role: "user" as const, content: `msg${i} ` + "x".repeat(500) }));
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
