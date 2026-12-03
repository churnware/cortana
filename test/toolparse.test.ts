import { describe, expect, test } from "bun:test";
import { parseLoose, parseReply } from "../src/core/toolparse.ts";
import type { ToolDef } from "../src/core/types.ts";

const tools: ToolDef[] = [
  { name: "Read", parameters: { type: "object", properties: { file_path: { type: "string" } } } },
  { name: "Bash", parameters: { type: "object", properties: { command: { type: "string" } } } },
];

const F = "```";
const call = (json: string, tag = "tool_call") => `${F}${tag}\n${json}\n${F}`;

describe("parseReply", () => {
  test("plain answer has no calls", () => {
    const r = parseReply(`All done.\n\n${F}ts\nconst x = {a: 1};\n${F}`, tools);
    expect(r.calls).toEqual([]);
    expect(r.errors).toEqual([]);
    expect(r.text).toContain("const x");
  });

  test("single call with prose before it", () => {
    const r = parseReply(`Let me look.\n\n${call('{"name": "Read", "arguments": {"file_path": "a.ts"}}')}`, tools);
    expect(r.text).toBe("Let me look.");
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]!.name).toBe("Read");
    expect(r.calls[0]!.arguments).toEqual({ file_path: "a.ts" });
    expect(r.calls[0]!.id).toMatch(/^call_\w{24}$/);
  });

  test("multiple calls, case-insensitive name, id prefix", () => {
    const r = parseReply(
      call('{"name":"read","arguments":{"file_path":"x"}}') + "\n" + call('{"name":"Bash","arguments":{"command":"ls"}}'),
      tools,
      "toolu_",
    );
    expect(r.calls.map((c) => c.name)).toEqual(["Read", "Bash"]);
    expect(r.calls[0]!.id.startsWith("toolu_")).toBe(true);
  });

  test("arguments containing a code fence and braces do not break parsing", () => {
    const cmd = "# T\n```js\nlet a = '}';\n```\n";
    const r = parseReply(call(JSON.stringify({ name: "Bash", arguments: { command: cmd } })), tools);
    expect(r.errors).toEqual([]);
    expect(r.calls[0]!.arguments.command).toBe(cmd);
  });

  test("repairs markdown escapes, smart quotes, raw newlines, trailing commas", () => {
    const mangled = '{“name”: “Bash”, "arguments": {"command": "echo a\\_b\nls",},}';
    const r = parseReply(call(mangled), tools);
    expect(r.errors).toEqual([]);
    expect(r.calls[0]!.arguments.command).toBe("echo a_b\nls");
  });

  test("json fence resembling a call is accepted; unknown names in json fences are prose", () => {
    expect(parseReply(call('{"name":"Bash","arguments":{"command":"pwd"}}', "json"), tools).calls).toHaveLength(1);
    const prose = parseReply(call('{"name":"alice","arguments":{}}', "json"), tools);
    expect(prose.calls).toHaveLength(0);
    expect(prose.errors).toHaveLength(0);
  });

  test("reports errors for unknown tools, broken and truncated JSON", () => {
    expect(parseReply(call('{"name":"Nope","arguments":{}}'), tools).errors[0]).toContain("unknown tool");
    expect(parseReply(call('{"name":"Bash","arguments":{"command": ls}}'), tools).errors[0]).toContain("invalid JSON");
    expect(parseReply(`${F}tool_call\n{"name":"Bash","arguments":{"command":"ls"`, tools).errors[0]).toContain("unbalanced");
  });

  test("arguments given as a JSON string or under alias keys", () => {
    const r = parseReply(call('{"tool":"Bash","input":"{\\"command\\":\\"ls\\"}"}'), tools);
    expect(r.calls[0]!.arguments).toEqual({ command: "ls" });
  });

  test("no tools means no parsing", () => {
    expect(parseReply(call('{"name":"Bash","arguments":{}}'), []).calls).toEqual([]);
  });
});

test("parseLoose reports failure", () => {
  expect(parseLoose("{nope").ok).toBe(false);
});

describe("unfenced calls (Copilot copy output)", () => {
  test("bare JSON line after prose", () => {
    const r = parseReply('I will list the files.\n\n{"name": "Bash", "arguments": {"command": "ls -la"}}\n', tools);
    expect(r.text).toBe("I will list the files.");
    expect(r.calls[0]!.arguments).toEqual({ command: "ls -la" });
  });

  test("leftover fence label is stripped from prose", () => {
    const r = parseReply('Checking.\ntool_call\n{"name": "Read", "arguments": {"file_path": "a"}}', tools);
    expect(r.text).toBe("Checking.");
    expect(r.calls).toHaveLength(1);
  });

  test("bare JSON without arguments key or with unknown name stays prose", () => {
    expect(parseReply('{"name": "Bash"}', tools).calls).toHaveLength(0);
    expect(parseReply('{"name": "Other", "arguments": {}}', tools).calls).toHaveLength(0);
  });

  test("truncated bare call asks for a repair instead of passing as prose (pi session, Dec 2026)", () => {
    // Copilot sent a long bash heredoc unfenced and the closing brace never arrived.
    const r = parseReply(
      'I’ll scaffold Wave 0.\n\n{"name":"bash","arguments":{"command":"python - <<\'PY\'\\nprint(1)\\nPY","timeout":60}',
      tools,
    );
    expect(r.calls).toHaveLength(0);
    expect(r.errors[0]).toContain("Bash call was sent without a tool_call block");
    expect(r.errors[0]).toContain("unbalanced");
    expect(r.text).toBe("I’ll scaffold Wave 0.");
  });

  test("bare call with broken JSON asks for a repair", () => {
    const r = parseReply('Running it.\n{"name": "Bash", "arguments": {"command": ls}}', tools);
    expect(r.calls).toHaveLength(0);
    expect(r.errors[0]).toContain("invalid JSON");
    expect(r.text).toBe("Running it.");
  });

  test("unbalanced bare JSON that is not a known tool call stays prose", () => {
    const r = parseReply('Example:\n{"name": "Other", "arguments": {', tools);
    expect(r.errors).toEqual([]);
    expect(r.text).toContain('"Other"');
    expect(parseReply('Config:\n{"debug": true,', tools).errors).toEqual([]);
  });

  test("prose ending in the word json is untouched when there are no calls", () => {
    expect(parseReply("Format it as json", tools).text).toBe("Format it as json");
  });
});

describe("Copilot's syntax-highlighting notice", () => {
  const notice = "Plain Text\ntool_call isn’t fully supported. Syntax highlighting is based on Plain Text.";

  test("is dropped from the prose before a tool call (as seen in a pi session)", () => {
    const r = parseReply(`${notice}\n${call('{"name": "Bash", "arguments": {"command": "ls"}}')}`, tools);
    expect(r.calls).toHaveLength(1);
    expect(r.text).toBe("");
  });

  test("is dropped before a bare call, keeping the note above it", () => {
    const r = parseReply(`Checking the folder.\n${notice}\n{"name": "Bash", "arguments": {"command": "ls"}}`, tools);
    expect(r.calls).toHaveLength(1);
    expect(r.text).toBe("Checking the folder.");
  });

  test("is dropped from a plain reply, but a prose line above it stays", () => {
    const reply = "Here is the config:\nyaml isn't fully supported. Syntax highlighting is based on Plain Text.\nkey: value";
    expect(parseReply(reply, tools).text).toBe("Here is the config:\nkey: value");
    expect(parseReply(`Done.\n${notice}\nhello`, []).text).toBe("Done.\nhello");
  });
});
