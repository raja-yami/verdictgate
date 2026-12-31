import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";
import { resolveReportTarget } from "../src/cli/output";
import { fixture } from "./paket3-fixture";

test("report directory supports repeated runs and existing --report-full directories", () => {
  const repo = fixture();
  try {
    const dir = join(repo.root, "reports");
    for (const flag of ["--report-dir", "--report-dir", "--report-full"]) {
      const result = repo.check("--fast", flag, dir);
      expect(result.status).toBe(0);
      const { report } = JSON.parse(result.stdout);
      expect(report).toMatch(/^verdictgate-\d{8}T\d{9}Z-\d+\.json$/);
      expect(JSON.parse(readFileSync(join(dir, report), "utf8"))).toHaveProperty("schemaVersion", 1);
    }
    expect(readdirSync(dir)).toHaveLength(3);
  } finally {
    repo.close();
  }
});

test("report targets allow a symlink or junction above the nearest existing directory", () => {
  const repo = fixture();
  try {
    const realBase = join(repo.root, "real");
    const realWork = join(realBase, "work");
    const ancestorLink = join(repo.root, "ancestor");
    mkdirSync(realWork, { recursive: true });
    symlinkSync(realBase, ancestorLink, process.platform === "win32" ? "junction" : "dir");
    const work = join(ancestorLink, "work");

    const explicit = repo.check("--fast", "--report-full", join(work, "report.json"));
    expect(explicit.status).toBe(0);
    expect(JSON.parse(readFileSync(join(realWork, "report.json"), "utf8")).schemaVersion).toBe(1);

    for (const [flag, target, outputDir] of [
      ["--report-full", work, realWork],
      ["--report-full", join(ancestorLink, "report.json"), realBase],
      ["--report-dir", join(work, "nested", "reports"), join(realWork, "nested", "reports")],
      ["--report-dir", join(ancestorLink, "nested-direct"), join(realBase, "nested-direct")],
    ]) {
      if (flag === "--report-full" && target.endsWith(".json")) {
        const res = repo.check("--fast", flag, target);
        expect(res.status).toBe(0);
        expect(JSON.parse(readFileSync(join(outputDir, "report.json"), "utf8")).schemaVersion).toBe(1);
        continue;
      }
      const result = repo.check("--fast", flag, target);
      expect(result.status).toBe(0);
      const { report } = JSON.parse(result.stdout);
      expect(report).toMatch(/^verdictgate-\d{8}T\d{9}Z-\d+\.json$/);
      expect(JSON.parse(readFileSync(join(outputDir, report), "utf8")).schemaVersion).toBe(1);
    }
  } finally {
    repo.close();
  }
}, 15_000);

test("report targets reject files, symlinks, and conflicting flags", () => {
  const repo = fixture();
  try {
    const file = join(repo.root, "existing.json");
    const dir = join(repo.root, "dir");
    const link = join(repo.root, "link");
    mkdirSync(dir);
    symlinkSync(dir, link, process.platform === "win32" ? "junction" : "dir");
    writeFileSync(file, "{}");
    for (const [args, note] of [
      [["--report-full", join(repo.root, "missing", "report.json")], "does not exist"],
      [["--report-full", file], "EEXIST"],
      [["--report-dir", join(file, "nested")], "must be a directory"],
      [["--report-full", link], "cannot be a symlink"],
      [["--report-dir", file], "must be a directory"],
      [["--report-dir", link], "cannot be a symlink"],
      [["--report-full", file, "--report-dir", dir], "mutually exclusive"],
    ] as const) {
      for (const schema of ["1", "2"]) {
        const result = repo.check("--fast", "--schema", schema, ...args);
        expect(result.status).toBe(2);
        const receipt = JSON.parse(result.stdout);
        expect(receipt.status).toBe("ERROR");
        // The compact schema may truncate the middle of a long diagnostic.
        if (schema === "2") expect(receipt.note).toContain(note);
      }
    }
    expect(readdirSync(dir)).toEqual([]);
    expect(readFileSync(file, "utf8")).toBe("{}");
  } finally {
    repo.close();
  }
});

test("manifest rejects --report-dir without creating it", () => {
  const repo = fixture();
  try {
    const dir = join(repo.root, "reports");
    const result = repo.invoke("manifest", "update", "--report-dir", dir);
    expect(result.status).toBe(2);
    expect(result.stdout).toContain("--report-dir is only available with check");
    expect(existsSync(dir)).toBe(false);
  } finally {
    repo.close();
  }
});

const cli = resolve("dist/cli.js");

test.each([
  ["outside Git", []],
  ["incompatible scope", ["--staged", "--base", "HEAD"]],
  ["invalid base", ["--base", "no-such-ref"]],
  ["missing config", ["--config", "missing.json"]],
] as const)("D1 leaves no directory after %s", (label, args) => {
  const repo = fixture();
  try {
    const parent = join(repo.root, label);
    const result = spawnSync(process.execPath, [cli, "check", "--json", "--report-dir", join(parent, "reports"), ...args], {
      env: { ...process.env, GIT_CEILING_DIRECTORIES: resolve(repo.root, "..") },
      cwd: label === "outside Git" ? repo.root : repo.cwd, encoding: "utf8",
    });
    expect(result.status).toBe(2);
    expect(existsSync(parent)).toBe(false);
  } finally {
    repo.close();
  }
});

test("D2 resolves relative directories from the caller for both schemas", () => {
  const repo = fixture();
  try {
    const cwd = join(repo.cwd, "sub");
    mkdirSync(cwd);
    for (const [flag, version] of [["--report-dir", 1], ["--report-dir", 2], ["--report-full", 1]] as const) {
      const dir = join(cwd, "nested", "reports");
      const before = existsSync(dir) ? readdirSync(dir) : [];
      const result = spawnSync(process.execPath, [cli, "check", "--fast", "--json", "--schema", String(version), flag, "nested/reports"], { cwd, encoding: "utf8" });
      expect(result.status).toBe(0);
      const added = readdirSync(dir).filter(name => !before.includes(name));
      expect(added).toHaveLength(1);
      if (version === 1) expect(JSON.parse(result.stdout).report).toBe(added[0]);
      const path = join(dir, added[0]);
      expect(JSON.parse(readFileSync(path, "utf8")).schemaVersion).toBe(version);
      if (process.platform !== "win32") {
        expect(statSync(dir).mode & 0o777).toBe(0o700);
        expect(statSync(path).mode & 0o777).toBe(0o600);
      }
    }
  } finally {
    repo.close();
  }
});

test("D2 rejects the same timestamp and PID without changing the first file", () => {
  const repo = fixture();
  try {
    const opts = () => new Map([["--report-dir", repo.root]]);
    const first = opts();
    const now = new Date(0);
    resolveReportTarget(first, now, 12);
    const path = first.get("--report-full")!;
    writeFileSync(path, "first", { flag: "wx" });
    const hash = () => createHash("sha256").update(readFileSync(path)).digest("hex");
    const original = hash();
    expect(() => resolveReportTarget(opts(), now, 12)).toThrow(/EEXIST/);
    expect(hash()).toBe(original);
  } finally {
    repo.close();
  }
});
