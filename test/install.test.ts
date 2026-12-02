import { expect, test } from "bun:test";
import { parse } from "jsonc-parser";
import {
  AGENT_SHELL_SETTING,
  agentShellIsPowerShell,
  setAgentShell,
  byokEnabled,
  enableByok,
  opencodeInstalled,
  opencodeProvider,
  opencodeRefresh,
  opencodeRemove,
  opencodeUpsert,
  piInstalled,
  piProvider,
  piRefresh,
  piRemove,
  piUpsert,
  vscodeIndex,
  vscodeProvider,
  vscodeRefresh,
  vscodeRemove,
  vscodeUpsert,
} from "../src/install.ts";
import { install, isInstalled, TARGETS, uninstall } from "../src/install.ts";
import { piArgs } from "../src/launch.ts";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const MODELS = [
  { id: "cortana", name: "CT Copilot (GPT-6.2 Sol)" },
  { id: "ct-gpt-6.2-sol", name: "CT GPT-6.2 Sol" },
];
const BASE = "http://127.0.0.1:4141";
const json = (t: string) => parse(t) as any;

test("opencode: adds the provider without disturbing comments or other settings", () => {
  const before = `{
  // my default
  "model": "ollama/qwen",
  "mcp": { "unity": { "type": "remote" } }
}
`;
  const after = opencodeUpsert(before, opencodeProvider(MODELS, BASE, "cortana"));
  expect(after).toContain("// my default");
  const doc = json(after);
  expect(doc.model).toBe("ollama/qwen");
  expect(doc.mcp.unity.type).toBe("remote");
  expect(doc.provider.cortana.options.baseURL).toBe(`${BASE}/v1`);
  expect(Object.keys(doc.provider.cortana.models)).toEqual(["cortana", "ct-gpt-6.2-sol"]);
  expect(opencodeInstalled(after)).toBe(true);
  // idempotent
  expect(opencodeUpsert(after, opencodeProvider(MODELS, BASE, "cortana"))).toBe(after);

  const removed = opencodeRemove(after);
  expect(opencodeInstalled(removed)).toBe(false);
  expect(json(removed).model).toBe("ollama/qwen");
  expect(removed).toContain("// my default");
});

test("opencode: creates a config from nothing; refresh keeps the base URL and only touches installs", () => {
  const fresh = opencodeUpsert("", opencodeProvider(MODELS.slice(0, 1), "http://127.0.0.1:9000", "{env:CORTANA_API_KEY}"));
  const refreshed = json(opencodeRefresh(fresh, MODELS));
  expect(refreshed.provider.cortana.options).toEqual({ baseURL: "http://127.0.0.1:9000/v1", apiKey: "{env:CORTANA_API_KEY}" });
  expect(Object.keys(refreshed.provider.cortana.models)).toEqual(["cortana", "ct-gpt-6.2-sol"]);
  expect(opencodeRefresh('{ "model": "x" }', MODELS)).toBe('{ "model": "x" }');
});

test("pi: adds an Anthropic provider to models.json next to others, then removes only it", () => {
  const before = `{
  // local models
  "providers": { "ollama": { "baseUrl": "http://localhost:11434/v1", "api": "openai-completions" } }
}
`;
  const after = piUpsert(before, piProvider(MODELS, BASE, "cortana"));
  expect(after).toContain("// local models");
  const doc = json(after);
  expect(doc.providers.ollama.api).toBe("openai-completions");
  expect(doc.providers.cortana).toMatchObject({ baseUrl: BASE, api: "anthropic-messages", apiKey: "cortana" });
  expect(doc.providers.cortana.models.map((m: any) => m.id)).toEqual(["cortana", "ct-gpt-6.2-sol"]);
  expect(doc.providers.cortana.models[1]).toMatchObject({ name: "CT GPT-6.2 Sol", input: ["text", "image"] });
  expect(piInstalled(after)).toBe(true);
  expect(piUpsert(after, piProvider(MODELS, BASE, "cortana"))).toBe(after);

  const removed = piRemove(after);
  expect(piInstalled(removed)).toBe(false);
  expect(json(removed).providers.ollama).toBeDefined();
  expect(removed).toContain("// local models");
});

test("pi: creates models.json from nothing; refresh keeps the base URL and key", () => {
  const fresh = piUpsert("", piProvider(MODELS.slice(0, 1), "http://127.0.0.1:9000", "$CORTANA_API_KEY"));
  const refreshed = json(piRefresh(fresh, MODELS)).providers.cortana;
  expect(refreshed).toMatchObject({ baseUrl: "http://127.0.0.1:9000", apiKey: "$CORTANA_API_KEY" });
  expect(refreshed.models.map((m: any) => m.id)).toEqual(["cortana", "ct-gpt-6.2-sol"]);
  expect(piRefresh('{ "providers": {} }', MODELS)).toBe('{ "providers": {} }');
});

test("pi: launch loads the extension and defaults to cortana's model", () => {
  expect(piArgs([], "ext.js")).toEqual(["-e", "ext.js", "--model", "cortana/cortana"]);
  expect(piArgs(["-p", "hi"], "ext.js")).toEqual(["-e", "ext.js", "--model", "cortana/cortana", "-p", "hi"]);
  expect(piArgs(["--model", "cortana/ct-gpt-6.2-sol"], "ext.js")).toEqual(["-e", "ext.js", "--model", "cortana/ct-gpt-6.2-sol"]);
  expect(piArgs(["update", "self"], "ext.js")).toEqual(["update", "self"]);
  // pi already loads an installed copy; loading it again would register its tools twice.
  expect(piArgs([], null)).toEqual(["--model", "cortana/cortana"]);
});

test("vscode: appends a Messages-API custom endpoint next to other providers, then removes only it", () => {
  const other = `[
  { "name": "Azure", "vendor": "azure" }
]`;
  const after = vscodeUpsert(other, vscodeProvider(MODELS, BASE, "cortana"));
  const doc = json(after);
  expect(doc).toHaveLength(2);
  expect(doc[0].vendor).toBe("azure");
  expect(doc[1]).toMatchObject({ name: "cortana", vendor: "customendpoint", apiType: "messages" });
  expect(doc[1].models[1]).toMatchObject({ id: "ct-gpt-6.2-sol", url: `${BASE}/v1/messages`, toolCalling: true });
  expect(vscodeIndex(after)).toBe(1);
  // upsert replaces in place
  expect(json(vscodeUpsert(after, vscodeProvider(MODELS.slice(0, 1), BASE, "cortana")))).toHaveLength(2);

  const removed = json(vscodeRemove(after));
  expect(removed).toEqual([{ name: "Azure", vendor: "azure" }]);
});

test("vscode: empty file, refresh, and a non-array file", () => {
  const fresh = vscodeUpsert("", vscodeProvider(MODELS.slice(0, 1), "http://127.0.0.1:9000", "cortana"));
  const refreshed = json(vscodeRefresh(fresh, MODELS));
  expect(refreshed[0].models.map((m: any) => m.id)).toEqual(["cortana", "ct-gpt-6.2-sol"]);
  expect(refreshed[0].models[1].url).toBe("http://127.0.0.1:9000/v1/messages");
  expect(vscodeRefresh("[]", MODELS)).toBe("[]");
  expect(() => vscodeUpsert("{}", {})).toThrow();
});

test("vscode: BYOK setting", () => {
  const settings = `{
  // keep me
  "editor.fontSize": 14,
}`;
  expect(byokEnabled(settings)).toBe(false);
  const on = enableByok(settings);
  expect(byokEnabled(on)).toBe(true);
  expect(on).toContain("// keep me");
  expect(byokEnabled(enableByok(""))).toBe(true);
});

test("vscode: agent shell detection", () => {
  const pwsh = JSON.stringify({ defaultShell: String.raw`C:\Program Files\PowerShell\7\pwsh.exe` });
  const bash = JSON.stringify({ defaultShell: String.raw`C:\Program Files\Git\bin\bash.exe` });
  // The shell the agent host resolved wins.
  expect(agentShellIsPowerShell("{}", pwsh)).toBe(true);
  expect(agentShellIsPowerShell("{}", bash)).toBe(false);
  // No agent has run yet: Windows falls back to defaultProfile, which defaults to PowerShell.
  expect(agentShellIsPowerShell("")).toBe(true);
  expect(agentShellIsPowerShell(`{ "terminal.integrated.defaultProfile.windows": "Git Bash" }`)).toBe(false);
  // An explicit agent profile is respected, whatever it is.
  expect(agentShellIsPowerShell(`{ "${AGENT_SHELL_SETTING}": "PowerShell" }`, pwsh)).toBe(false);
});

test("vscode: switching agents to Git Bash keeps the file", () => {
  const out = setAgentShell(`{
  // keep me
  "editor.fontSize": 14,
}`);
  expect(out).toContain("// keep me");
  expect((parse(out) as Record<string, unknown>)[AGENT_SHELL_SETTING]).toBe("Git Bash");
  expect(agentShellIsPowerShell(out, JSON.stringify({ defaultShell: "pwsh.exe" }))).toBe(false);
  expect(agentShellIsPowerShell(setAgentShell(""))).toBe(false);
});

test("pi: install also puts the extension in pi's extensions folder, uninstall removes it", () => {
  const dir = mkdtempSync(join(tmpdir(), "cortana-pi-"));
  const prev = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  try {
    const ext = join(dir, "extensions", "cortana.js");
    const added = install(TARGETS.pi!, MODELS, BASE, false);
    expect(added.map((r) => r.file)).toEqual([join(dir, "models.json"), ext]);
    expect(added.every((r) => r.changed && !r.error)).toBe(true);
    expect(readFileSync(ext, "utf8")).toContain("background_start");
    expect(isInstalled(TARGETS.pi!)).toBe(true);
    expect(install(TARGETS.pi!, MODELS, BASE, false).some((r) => r.changed)).toBe(false);
    const removed = uninstall(TARGETS.pi!);
    expect(removed.every((r) => r.changed)).toBe(true);
    expect(existsSync(ext)).toBe(false);
  } finally {
    if (prev === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prev;
    rmSync(dir, { recursive: true, force: true });
  }
});
