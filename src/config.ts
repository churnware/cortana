import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOME } from "./browser/context.ts";
import type { ModelInfo } from "./core/models.ts";

/** User settings in ~/.cortana/config.json. */
export interface Config {
  /** Copilot model id used for the "cortana" alias (see `cortana models`). Default: the first one offered. */
  model?: string;
  /** Copilot's Work IQ (grounding in your mail, files and meetings). Default false: cortana turns it off. */
  workIq?: boolean;
}

const CONFIG_FILE = join(HOME, "config.json");
/** The model picker's choices as last read, so commands that don't open Copilot can list them. */
const MODELS_FILE = join(HOME, "models.json");

function readJson<T>(file: string, fallback: T): T {
  try {
    return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as T) : fallback;
  } catch {
    return fallback;
  }
}

export const loadConfig = (): Config => readJson<Config>(CONFIG_FILE, {});

export function saveConfig(patch: Config): Config {
  const next = { ...loadConfig(), ...patch };
  mkdirSync(HOME, { recursive: true });
  writeFileSync(CONFIG_FILE, JSON.stringify(next, null, 2) + "\n");
  return next;
}

/** Models with a picker group (caches from older versions also held group-less entries). */
export const cachedModels = (): ModelInfo[] => readJson<ModelInfo[]>(MODELS_FILE, []).filter((m) => m.group);

export function cacheModels(models: ModelInfo[]): void {
  if (!models.length) return;
  mkdirSync(HOME, { recursive: true });
  writeFileSync(MODELS_FILE, JSON.stringify(models, null, 2) + "\n");
}
