import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOME } from "./browser/context.ts";

export const REPO = "churnware/cortana";
/** The app's own directory (holds package.json). */
export const ROOT = join(import.meta.dir, "..");

const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { version?: string };
export const VERSION: string = pkg.version ?? "0.0.0";

/** Parse "1.2.3", "v1.2.3" or "1.2.3-rc.1"; null if it isn't semver. */
export function parseSemver(v: string): { core: [number, number, number]; pre: string[] } | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(v.trim());
  if (!m) return null;
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split(".") : [] };
}

/** Semver precedence: negative if a < b, 0 if equal, positive if a > b. Non-semver sorts lowest. */
export function compareSemver(a: string, b: string): number {
  const x = parseSemver(a);
  const y = parseSemver(b);
  if (!x || !y) return x ? 1 : y ? -1 : 0;
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i]! - y.core[i]!;
  // a release outranks its prereleases
  if (!x.pre.length || !y.pre.length) return y.pre.length - x.pre.length;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn && Number(p) !== Number(q)) return Number(p) - Number(q);
    if (pn !== qn) return pn ? -1 : 1;
    if (p !== q) return p < q ? -1 : 1;
  }
  return 0;
}

/**
 * How this copy was installed. "git": a source checkout; "branch": the installer pointed at a branch;
 * "release": the installer pinned a tag (or an install from before install.json existed).
 * Only "release" installs check for and offer updates.
 */
export function installKind(root = ROOT): "git" | "branch" | "release" {
  if (existsSync(join(root, ".git"))) return "git";
  try {
    const { ref } = JSON.parse(readFileSync(join(root, "install.json"), "utf8")) as { ref?: string };
    if (ref && !parseSemver(ref)) return "branch";
  } catch {}
  return "release";
}

const CACHE_FILE = join(HOME, "update.json");
const CHECK_EVERY = 24 * 60 * 60_000;

interface UpdateCache {
  checked: number;
  latest?: string;
}

const readCache = (): UpdateCache | null => {
  try {
    return JSON.parse(readFileSync(CACHE_FILE, "utf8")) as UpdateCache;
  } catch {
    return null;
  }
};

const checksEnabled = () => !process.env.CORTANA_NO_UPDATE_CHECK && installKind() === "release";

/** The newest release tag on GitHub (e.g. "v0.2.0"), or null if it can't be read. */
export async function fetchLatest(timeout = 5_000): Promise<string | null> {
  try {
    const r = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { accept: "application/vnd.github+json", "user-agent": "cortana" },
      signal: AbortSignal.timeout(timeout),
    });
    if (!r.ok) return null;
    const { tag_name } = (await r.json()) as { tag_name?: string };
    return tag_name && parseSemver(tag_name) ? tag_name : null;
  } catch {
    return null;
  }
}

/** A newer release known from the last check, without touching the network. */
export function knownUpdate(): string | null {
  if (!checksEnabled()) return null;
  const latest = readCache()?.latest;
  return latest && compareSemver(latest, VERSION) > 0 ? latest : null;
}

/** Ask GitHub for the latest release at most once a day; returns a newer tag if there is one. */
export async function refreshUpdate(): Promise<string | null> {
  if (!checksEnabled()) return null;
  const cache = readCache();
  if (cache && Date.now() - cache.checked < CHECK_EVERY) return knownUpdate();
  const latest = await fetchLatest(3_000);
  try {
    mkdirSync(HOME, { recursive: true });
    writeFileSync(CACHE_FILE, JSON.stringify({ checked: Date.now(), latest: latest ?? cache?.latest } satisfies UpdateCache) + "\n");
  } catch {}
  return knownUpdate();
}
