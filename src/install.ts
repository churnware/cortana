/**
 * Permanent client integrations: `cortana install <target>` writes a cortana entry into a client's
 * own config so its model picker lists cortana's models without going through `cortana launch`.
 *
 * Every edit goes through jsonc-parser, so comments and formatting in the user's files survive.
 * Only the cortana entry is ever touched. Installed entries are refreshed whenever the model list
 * changes (see refreshInstalls), keeping the base URL and key they were installed with.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { applyEdits, modify, parse, type ModificationOptions } from "jsonc-parser";
import type { ListedModel } from "./core/models.ts";

const FORMAT: ModificationOptions = { formattingOptions: { insertSpaces: true, tabSize: 2, eol: "\n" } };

/** The name every cortana entry carries, in OpenCode's and pi's provider maps and VS Code's provider list. */
export const ENTRY = "cortana";

const edit = (text: string, path: (string | number)[], value: unknown, isArrayInsertion = false) =>
  applyEdits(text, modify(text, path, value, { ...FORMAT, isArrayInsertion }));

const parseJsonc = (text: string): unknown => parse(text, [], { allowTrailingComma: true });

// ---------------------------------------------------------------- OpenCode

/** OpenCode's `provider.cortana` block, over the OpenAI-compatible API. */
export function opencodeProvider(models: ListedModel[], base: string, apiKey: string) {
  return {
    npm: "@ai-sdk/openai-compatible",
    name: "cortana",
    options: { baseURL: `${base}/v1`, apiKey },
    models: opencodeModels(models),
  };
}

const opencodeModels = (models: ListedModel[]) =>
  Object.fromEntries(models.map((m) => [m.id, { name: m.name, tool_call: true, attachment: true }]));

export function opencodeInstalled(text: string): boolean {
  const doc = parseJsonc(text) as { provider?: Record<string, unknown> } | undefined;
  return !!doc?.provider?.[ENTRY];
}

export const opencodeUpsert = (text: string, provider: unknown) => edit(text || "{}", ["provider", ENTRY], provider);
export const opencodeRemove = (text: string) => (opencodeInstalled(text) ? edit(text, ["provider", ENTRY], undefined) : text);
/** Rewrite only the model list of an installed entry. */
export const opencodeRefresh = (text: string, models: ListedModel[]) =>
  opencodeInstalled(text) ? edit(text, ["provider", ENTRY, "models"], opencodeModels(models)) : text;

// ---------------------------------------------------------------- pi

/** pi's `providers.cortana` block (models.json), over the Anthropic Messages API. */
export function piProvider(models: ListedModel[], base: string, apiKey: string) {
  return { name: "cortana", baseUrl: base, api: "anthropic-messages", apiKey, models: piModels(models) };
}

/** pi maps its thinking levels onto Anthropic thinking budgets, which cortana reads as effort. */
export const piModels = (models: ListedModel[]) =>
  models.map((m) => ({
    id: m.id,
    name: m.name,
    reasoning: true,
    input: ["text", "image"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128_000,
    maxTokens: 16_000,
  }));

export function piInstalled(text: string): boolean {
  const doc = parseJsonc(text) as { providers?: Record<string, unknown> } | undefined;
  return !!doc?.providers?.[ENTRY];
}

export const piUpsert = (text: string, provider: unknown) => edit(text.trim() ? text : "{}", ["providers", ENTRY], provider);
export const piRemove = (text: string) => (piInstalled(text) ? edit(text, ["providers", ENTRY], undefined) : text);
/** Rewrite only the model list of an installed entry. */
export const piRefresh = (text: string, models: ListedModel[]) =>
  piInstalled(text) ? edit(text, ["providers", ENTRY, "models"], piModels(models)) : text;

// ---------------------------------------------------------------- VS Code

interface VscodeProvider {
  name?: string;
  vendor?: string;
  models?: { url?: string }[];
}

/** VS Code's Custom Endpoint provider over the Anthropic Messages API (chatLanguageModels.json). */
export function vscodeProvider(models: ListedModel[], base: string, apiKey: string) {
  return { name: ENTRY, vendor: "customendpoint", apiKey, apiType: "messages", models: vscodeModels(models, `${base}/v1/messages`) };
}

const vscodeModels = (models: ListedModel[], url: string) =>
  models.map((m) => ({
    id: m.id,
    name: m.name,
    url,
    toolCalling: true,
    vision: true,
    maxInputTokens: 128_000,
    maxOutputTokens: 16_000,
    supportsReasoningEffort: ["low", "medium", "high"],
    reasoningEffortFormat: "messages",
  }));

/** Index of the cortana entry in a chatLanguageModels.json array, or -1. */
export function vscodeIndex(text: string): number {
  const doc = parseJsonc(text);
  if (!Array.isArray(doc)) return -1;
  return (doc as VscodeProvider[]).findIndex((p) => p?.vendor === "customendpoint" && p?.name === ENTRY);
}

export function vscodeUpsert(text: string, provider: unknown): string {
  const src = text.trim() ? text : "[]";
  if (!Array.isArray(parseJsonc(src))) throw new Error("expected a JSON array of model providers");
  const i = vscodeIndex(src);
  return i >= 0 ? edit(src, [i], provider) : edit(src, [-1], provider, true);
}

export function vscodeRemove(text: string): string {
  const i = vscodeIndex(text);
  return i >= 0 ? edit(text, [i], undefined) : text;
}

export function vscodeRefresh(text: string, models: ListedModel[]): string {
  const i = vscodeIndex(text);
  if (i < 0) return text;
  const entry = (parseJsonc(text) as VscodeProvider[])[i]!;
  const url = entry.models?.find((m) => m?.url)?.url;
  return url ? edit(text, [i, "models"], vscodeModels(models, url)) : text;
}

/** VS Code settings.json: is BYOK enabled for the Copilot agent harness? */
export const BYOK_SETTING = "chat.agentHost.byokModels.enabled";
export const byokEnabled = (settings: string) => (parseJsonc(settings) as Record<string, unknown> | undefined)?.[BYOK_SETTING] === true;
export const enableByok = (settings: string) => edit(settings.trim() ? settings : "{}", [BYOK_SETTING], true);

/**
 * The terminal profile VS Code's agents run commands in on Windows. Unset, VS Code falls back to
 * terminal.integrated.defaultProfile.windows, which itself defaults to PowerShell.
 */
export const AGENT_SHELL_SETTING = "terminal.integrated.agentHostProfile.windows";
export const GIT_BASH_PROFILE = "Git Bash";
const POWERSHELL = /pwsh|powershell/i;

/** Where the agent host records the shell it resolved (absent until an agent has run). */
export const agentHostConfigFile = (userDir: string) => join(userDir, "globalStorage", "agent-host-config.json");

/**
 * Do VS Code agents run commands in PowerShell? Trusts the shell the agent host resolved, else
 * infers it from settings. An agent profile the user set explicitly is left alone.
 */
export function agentShellIsPowerShell(settings: string, hostConfig?: string): boolean {
  const s = (parseJsonc(settings) ?? {}) as Record<string, unknown>;
  if (s[AGENT_SHELL_SETTING]) return false;
  const resolved = hostConfig ? (parseJsonc(hostConfig) as { defaultShell?: unknown } | undefined)?.defaultShell : undefined;
  if (typeof resolved === "string" && resolved) return POWERSHELL.test(resolved);
  const fallback = s["terminal.integrated.defaultProfile.windows"];
  return typeof fallback !== "string" || POWERSHELL.test(fallback);
}

export const setAgentShell = (settings: string, profile = GIT_BASH_PROFILE) =>
  edit(settings.trim() ? settings : "{}", [AGENT_SHELL_SETTING], profile);

/** Git for Windows' bash, which VS Code offers as the "Git Bash" profile. */
export function gitBashPath(): string | undefined {
  const roots = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, "Programs")];
  return roots.filter((r): r is string => !!r).map((r) => join(r, "Git", "bin", "bash.exe")).find(existsSync);
}

// ---------------------------------------------------------------- targets

export interface Target {
  about: string;
  /** Config files this target writes to; empty when the client isn't set up on this machine. */
  files(): string[];
  installed(text: string): boolean;
  upsert(text: string, models: ListedModel[], base: string, keyed: boolean): string;
  remove(text: string): string;
  refresh(text: string, models: ListedModel[]): string;
  /** A file cortana owns outright (written whole, deleted on uninstall), installed alongside the config entry. */
  extension?: { file(): string; source(): string };
}

const xdgConfig = () => process.env.XDG_CONFIG_HOME || join(homedir(), ".config");

/** OpenCode's global config: $OPENCODE_CONFIG, else the first of its config files that exists. */
export function opencodeConfigFile(): string {
  if (process.env.OPENCODE_CONFIG) return process.env.OPENCODE_CONFIG;
  const dir = join(xdgConfig(), "opencode");
  const names = ["opencode.json", "opencode.jsonc", "config.json"];
  return names.map((n) => join(dir, n)).find(existsSync) ?? join(dir, names[0]!);
}

/** pi's agent directory: $PI_CODING_AGENT_DIR, else ~/.pi/agent. */
export const piAgentDir = () => process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");

/** cortana's pi extension (provider hand-over and background jobs), shipped next to this file. */
export const piExtensionSource = () => readFileSync(join(import.meta.dir, "pi-extension.js"), "utf8");

/** Where `install pi` puts the extension: pi loads every extension in this folder on its own. */
export const piInstalledExtension = () => join(piAgentDir(), "extensions", "cortana.js");

/** The User folder of every VS Code flavour installed here. */
export function vscodeUserDirs(): string[] {
  const root =
    process.platform === "win32"
      ? process.env.APPDATA || join(homedir(), "AppData", "Roaming")
      : process.platform === "darwin"
        ? join(homedir(), "Library", "Application Support")
        : xdgConfig();
  return ["Code", "Code - Insiders", "VSCodium"].map((f) => join(root, f, "User")).filter(existsSync);
}

export const TARGETS: Record<string, Target> = {
  opencode: {
    about: "OpenCode's model picker, via the OpenAI API",
    files: () => {
      const f = opencodeConfigFile();
      return existsSync(dirname(f)) || Bun.which("opencode") ? [f] : [];
    },
    installed: opencodeInstalled,
    // OpenCode expands {env:…}, so a gateway key stays out of the file.
    upsert: (text, models, base, keyed) => opencodeUpsert(text, opencodeProvider(models, base, keyed ? "{env:CORTANA_API_KEY}" : "cortana")),
    remove: opencodeRemove,
    refresh: opencodeRefresh,
  },
  pi: {
    about: "pi's model picker, via the Anthropic API",
    files: () => (existsSync(piAgentDir()) || Bun.which("pi") ? [join(piAgentDir(), "models.json")] : []),
    installed: piInstalled,
    // pi expands $NAME in apiKey, so a gateway key stays out of the file.
    upsert: (text, models, base, keyed) => piUpsert(text, piProvider(models, base, keyed ? "$CORTANA_API_KEY" : "cortana")),
    remove: piRemove,
    refresh: piRefresh,
    extension: { file: piInstalledExtension, source: piExtensionSource },
  },
  vscode: {
    about: "VS Code chat and agents, via the Anthropic API",
    files: () => vscodeUserDirs().map((d) => join(d, "chatLanguageModels.json")),
    installed: (text) => vscodeIndex(text) >= 0,
    // ${input:…} makes VS Code ask for the key once and keep it in its secret storage.
    upsert: (text, models, base, keyed) => vscodeUpsert(text, vscodeProvider(models, base, keyed ? "${input:cortanaApiKey}" : "cortana")),
    remove: vscodeRemove,
    refresh: vscodeRefresh,
  },
};

const read = (file: string) => (existsSync(file) ? readFileSync(file, "utf8") : "");

/** Write `next` if it differs from what's there; true when the file changed. */
function save(file: string, before: string, next: string): boolean {
  if (next === before) return false;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, next.endsWith("\n") ? next : next + "\n");
  return true;
}

export interface FileResult {
  file: string;
  changed: boolean;
  error?: string;
}

function eachFile(target: Target, fn: (text: string) => string): FileResult[] {
  return target.files().map((file) => {
    try {
      const before = read(file);
      return { file, changed: save(file, before, fn(before)) };
    } catch (e) {
      return { file, changed: false, error: (e as Error).message };
    }
  });
}

/** Write the target's extension file whole, or delete it. */
function syncExtension(t: Target, keep: boolean): FileResult[] {
  if (!t.extension) return [];
  const file = t.extension.file();
  try {
    if (!keep) {
      const had = existsSync(file);
      rmSync(file, { force: true });
      return [{ file, changed: had }];
    }
    const next = t.extension.source();
    if (read(file) === next) return [{ file, changed: false }];
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, next);
    return [{ file, changed: true }];
  } catch (e) {
    return [{ file, changed: false, error: (e as Error).message }];
  }
}

export const install = (t: Target, models: ListedModel[], base: string, keyed: boolean) => [
  ...eachFile(t, (text) => t.upsert(text, models, base, keyed)),
  ...syncExtension(t, true),
];

export const uninstall = (t: Target) => [...eachFile(t, (text) => (text ? t.remove(text) : text)), ...syncExtension(t, false)];

/** Is the target installed in any of its files? */
export const isInstalled = (t: Target) => t.files().some((f) => existsSync(f) && t.installed(read(f)));

/** Bring every installed entry's model list up to date. Never throws; returns the files it rewrote. */
export function refreshInstalls(models: ListedModel[]): string[] {
  const changed: string[] = [];
  for (const t of Object.values(TARGETS)) {
    for (const r of eachFile(t, (text) => (text ? t.refresh(text, models) : text))) if (r.changed) changed.push(r.file);
    // An update may ship a newer extension; only installed targets get it.
    if (t.extension && isInstalled(t)) for (const r of syncExtension(t, true)) if (r.changed) changed.push(r.file);
  }
  return changed;
}
