/**
 * Cut a release: bump package.json, commit, and tag vX.Y.Z. Pushing the tag runs
 * .github/workflows/release.yml, which tests and publishes the GitHub Release.
 *
 *   bun run release patch|minor|major     bump from the current version
 *   bun run release 1.2.0[-rc.1]          set an explicit version (the current one just tags it)
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { compareSemver, parseSemver } from "../src/version.ts";

const root = join(import.meta.dir, "..");
const pkgFile = join(root, "package.json");

const git = (...args: string[]) => {
  const r = Bun.spawnSync(["git", ...args], { cwd: root, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString().trim()}`);
  return r.stdout.toString().trim();
};
const run = (cmd: string[]) => {
  console.log(`$ ${cmd.join(" ")}`);
  if (Bun.spawnSync(cmd, { cwd: root, stdout: "inherit", stderr: "inherit" }).exitCode) process.exit(1);
};
const fail = (msg: string): never => {
  console.error(msg);
  process.exit(1);
};

const arg = process.argv[2];
if (!arg) fail("usage: bun run release <patch|minor|major|x.y.z>");

const text = readFileSync(pkgFile, "utf8");
const current = (JSON.parse(text) as { version: string }).version;
const cur = parseSemver(current) ?? fail(`package.json version is not semver: ${current}`);

let next: string;
if (arg === "patch" || arg === "minor" || arg === "major") {
  const [ma, mi, pa] = cur.core;
  // bumping a prerelease of the same core finishes it (1.2.0-rc.1 + patch = 1.2.0)
  next =
    arg === "major" ? `${ma + 1}.0.0`
    : arg === "minor" ? `${ma}.${mi + 1}.0`
    : cur.pre.length ? `${ma}.${mi}.${pa}`
    : `${ma}.${mi}.${pa + 1}`;
} else {
  next = arg!.replace(/^v/, "");
  if (!parseSemver(next)) fail(`not a semver version: ${arg}`);
  if (compareSemver(next, current) < 0) fail(`${next} is older than the current ${current}`);
}
const tag = `v${next}`;

if (git("status", "--porcelain")) fail("Working tree is not clean; commit or stash first.");
const branch = git("rev-parse", "--abbrev-ref", "HEAD");
if (branch !== "main") fail(`Releases are cut from main (on ${branch}).`);
if (git("tag", "--list", tag)) fail(`Tag ${tag} already exists.`);

run(["bun", "test"]);
run(["bunx", "tsc", "--noEmit"]);

if (next !== current) {
  writeFileSync(pkgFile, text.replace(/("version":\s*")[^"]+(")/, `$1${next}$2`));
  git("add", "package.json");
  git("commit", "-m", `Release ${tag}`);
}
git("tag", "-a", tag, "-m", tag);

console.log(`\nTagged ${tag}. Publish it with:\n\n  git push origin main ${tag}\n`);
