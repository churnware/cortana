import { describe, expect, test } from "bun:test";
import { clipMiddle, latestRequest, renderCatalog, renderDelta, renderPrompt, renderTool, shortenArgs } from "../src/core/prompt.ts";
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

describe("past tool-call arguments", () => {
  const file = "// line\n".repeat(1_000); // 8,000 chars
  const write = (i: number) => [
    { role: "assistant" as const, content: "", toolCalls: [{ id: `w${i}`, name: "Write", arguments: { file_path: `/p/f${i}.ts`, content: file } }] },
    { role: "tool" as const, toolCallId: `w${i}`, toolName: "Write", content: "File created successfully" },
  ];

  test("shortenArgs keeps short values and nested structure", () => {
    const out = shortenArgs({ path: "/a", edits: [{ old: "x".repeat(500), n: 1 }] }, 100);
    expect(out.path).toBe("/a");
    expect(out.edits[0]!.n).toBe(1);
    expect(out.edits[0]!.old.length).toBeLessThan(140);
    expect(out.edits[0]!.old).toContain("more chars, shortened in history");
  });

  test("old calls are shortened hard, recent ones lightly, paths intact", () => {
    const messages = [{ role: "user" as const, content: "build a game" }, ...write(1), ...write(2), ...write(3), ...write(4)];
    const p = renderPrompt({ ...base, messages }, { recentTurns: 2 });
    expect(p).toContain('"file_path":"/p/f1.ts"');
    expect(p).toContain('"file_path":"/p/f4.ts"');
    expect(p).not.toContain(file);
    expect(p.match(/shortened in history/g)!.length).toBe(4);
    expect(p).toContain("always send complete content in new actions");
    // The recent call (f4) keeps a ~2,000-char head; older ones ~200.
    const kept = (path: string) => {
      const start = p.indexOf(`"file_path":"${path}"`);
      return p.slice(start, p.indexOf("shortened in history", start)).split("// line").length - 1;
    };
    expect(kept("/p/f4.ts")).toBeGreaterThan(200);
    expect(kept("/p/f1.ts")).toBeLessThan(25);
  });

  test("a long build stays well under budget without dropping turns", () => {
    const messages = [{ role: "user" as const, content: "build a game" }, ...Array.from({ length: 40 }, (_, i) => write(i)).flat()];
    const p = renderPrompt({ ...base, messages });
    expect(p).not.toContain("earlier message(s) omitted");
    expect(p.length).toBeLessThan(40_000);
  });

  test("the call passed to the harness is not modified", () => {
    const messages = [{ role: "user" as const, content: "go" }, ...write(1)];
    renderPrompt({ ...base, messages }, { recentTurns: 0 });
    expect((messages[1] as any).toolCalls[0].arguments.content).toBe(file);
  });
});

describe("request quoted in the closing section", () => {
  test("skips reminders and trailing context notices", () => {
    const messages = [
      { role: "user" as const, content: "<system-reminder>\nemail: x\n</system-reminder>\n\nMake a snake game" },
      { role: "user" as const, content: "# Environment\ncwd: /x\n## Skills\n- lots" },
    ];
    expect(latestRequest(messages)).toBe("Make a snake game");
    const p = renderPrompt({ ...base, messages });
    expect(p.slice(p.indexOf("## Your turn"))).toContain("> Make a snake game");
  });

  test("during a tool loop, the request is found behind tool results", () => {
    const messages = [
      { role: "user" as const, content: "Old task" },
      { role: "assistant" as const, content: "done" },
      { role: "user" as const, content: "Build the renderer\nwith WebGPU" },
      { role: "assistant" as const, content: "", toolCalls: [{ id: "c1", name: "Read", arguments: {} }] },
      { role: "tool" as const, toolCallId: "c1", content: "x" },
    ];
    expect(latestRequest(messages)).toBe("Build the renderer\nwith WebGPU");
    const d = renderDelta(messages.slice(4), { ...base, messages });
    expect(d).toContain("> Build the renderer\n> with WebGPU");
  });

  test("no user text means no quote", () => {
    expect(latestRequest([{ role: "user", content: "<system-reminder>x</system-reminder>" }])).toBeNull();
  });
});

test("a large tool set is compacted to fit the catalog budget", () => {
  const tools = Array.from({ length: 80 }, (_, i) => ({
    name: `tool_${i}`,
    description: "Does a thing. ".repeat(60),
    parameters: {
      type: "object",
      properties: Object.fromEntries(
        Array.from({ length: 6 }, (_, j) => [`p${j}`, { type: "string", description: "A parameter. ".repeat(20) }]),
      ),
      required: ["p0"],
    },
  }));
  const full = renderCatalog(tools, 600, Infinity);
  const fitted = renderCatalog(tools, 600, 30_000);
  expect(full.length).toBeGreaterThan(80_000);
  expect(fitted.length).toBeLessThanOrEqual(30_000);
  expect(fitted).toContain("### tool_79");
  expect(fitted).toContain("- p0: string");
  expect(fitted).toContain("- p5?: string");
  // A small set keeps full detail.
  expect(renderCatalog(tools.slice(0, 3), 600, 30_000)).toBe(renderCatalog(tools.slice(0, 3), 600, Infinity));
});
