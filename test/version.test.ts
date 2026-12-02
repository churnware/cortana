import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareSemver, installKind, parseSemver } from "../src/version.ts";

test("parseSemver", () => {
  expect(parseSemver("v1.2.3")).toEqual({ core: [1, 2, 3], pre: [] });
  expect(parseSemver("1.2.3-rc.1+build")).toEqual({ core: [1, 2, 3], pre: ["rc", "1"] });
  expect(parseSemver("main")).toBeNull();
  expect(parseSemver("1.2")).toBeNull();
});

test("compareSemver orders by semver precedence", () => {
  const sorted = ["1.0.0-alpha", "1.0.0-alpha.1", "1.0.0-alpha.beta", "1.0.0-beta", "1.0.0-beta.2", "1.0.0-beta.11", "1.0.0-rc.1", "1.0.0", "1.0.1", "1.1.0", "v1.10.0", "2.0.0"];
  for (let i = 1; i < sorted.length; i++) {
    expect(compareSemver(sorted[i - 1]!, sorted[i]!)).toBeLessThan(0);
    expect(compareSemver(sorted[i]!, sorted[i - 1]!)).toBeGreaterThan(0);
  }
  expect(compareSemver("v0.2.0", "0.2.0")).toBe(0);
  expect(compareSemver("main", "0.0.1")).toBeLessThan(0);
});

test("installKind", () => {
  const dir = () => mkdtempSync(join(tmpdir(), "cortana-kind-"));
  const git = dir();
  mkdirSync(join(git, ".git"));
  expect(installKind(git)).toBe("git");
  const branch = dir();
  writeFileSync(join(branch, "install.json"), '{ "ref": "main" }');
  expect(installKind(branch)).toBe("branch");
  const tagged = dir();
  writeFileSync(join(tagged, "install.json"), '{ "ref": "v0.2.0" }');
  expect(installKind(tagged)).toBe("release");
  expect(installKind(dir())).toBe("release");
});
