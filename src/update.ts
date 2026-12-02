import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { stopGateway } from "./launch.ts";
import { paint, say } from "./ui.ts";
import { REPO, ROOT, VERSION, compareSemver, fetchLatest, installKind } from "./version.ts";

/**
 * Replace this install with the latest release by re-running the official installer for that tag
 * against the same directory. ~/.cortana (profile, cookies, config) lives elsewhere and is kept.
 */
export async function update(opts: { force?: boolean } = {}): Promise<number> {
  const kind = installKind();
  if (kind === "git") {
    say.info(`This is a git checkout ${paint.dim(`(${ROOT})`)}. Update it with ${paint.cyan("git pull && bun install")}.`);
    return 0;
  }

  say.info("Checking for the latest release");
  const latest = await fetchLatest();
  if (!latest) throw new Error(`Could not read the latest release from github.com/${REPO}. Try again later.`);
  const newer = compareSemver(latest, VERSION) > 0;
  if (!newer && !opts.force && kind === "release") {
    say.ok(`Up to date ${paint.dim(`(v${VERSION})`)}`);
    return 0;
  }
  say.info(`Updating ${paint.dim(kind === "branch" ? "branch install" : `v${VERSION}`)} ${paint.blue("→")} ${paint.mint(latest)}`);

  // A gateway started by `launch` runs from these files; stop it before they are replaced.
  await stopGateway();

  const win = process.platform === "win32";
  const url = `https://raw.githubusercontent.com/${REPO}/${latest}/install.${win ? "ps1" : "sh"}`;
  // Use the absolute path to Windows PowerShell: a bare "powershell" can resolve to a stray
  // powershell.exe in the current directory (or a relative PATH entry) and fail with EFTYPE.
  const shell = win ? windowsPowerShell() : "bash";
  const args = win
    ? ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", `irm '${url}' | iex`]
    : ["-c", `curl -fsSL '${url}' | bash`];
  const r = spawnSync(shell, args, {
    stdio: "inherit",
    // The installer removes ROOT, so don't run from inside it. os.homedir() is always a native
    // path; $HOME may be an MSYS-style "/c/Users/..." under Git Bash.
    cwd: homedir(),
    env: { ...process.env, CORTANA_REF: latest, CORTANA_INSTALL_DIR: ROOT, CORTANA_ADD_TO_PATH: "0" },
  });
  if (r.error) {
    const manual = win ? `irm '${url}' | iex` : `curl -fsSL '${url}' | bash`;
    throw new Error(`Could not run the installer (${r.error.message}). Run it manually: ${manual}`);
  }
  return r.status ?? 1;
}

function windowsPowerShell(): string {
  const root = process.env.SystemRoot ?? process.env.windir ?? "C:\\Windows";
  const exe = join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return existsSync(exe) ? exe : "powershell.exe";
}
