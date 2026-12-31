import { closeSync, existsSync, ftruncateSync, mkdirSync, openSync, symlinkSync, utimesSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { execute } from "../src/gate";
import { readContainedRegularFile } from "../src/gate/path";
import * as fs from "node:fs";
import * as runner from "../src/gate/runner";
import { run } from "../src/gate/runner";
import { fixture } from "./paket3-fixture";

const tap = "TAP version 13\nok 1 - report\n1..1\n";

test("uses a fresh regular report and rejects an oversized report", async () => {
  const repo = fixture({
    "write.cjs": `require("node:fs").writeFileSync("report.tap", ${JSON.stringify(tap)});\n`,
    "large.cjs": 'require("node:fs").truncateSync("report.tap", 16 * 1024 * 1024 + 1);\n',
  });
  try {
    const options = { cwd: repo.cwd, repoRoot: repo.cwd, reportPath: "report.tap", reportFormat: "tap" as const };
    expect(await run("test", "node write.cjs", 5000, false, false, "test", undefined, options)).toMatchObject({
      exit: 0,
      testsRan: 1,
      testsPassed: 1,
    });
    expect(readContainedRegularFile(repo.cwd, repo.cwd, "report.tap")).toBe(tap);
    expect(await run("test", "node large.cjs", 5000, false, false, "test", undefined, options)).toMatchObject({
      error: "UNVERIFIED_TEST_OUTPUT",
    });
  } finally {
    repo.close();
  }
});

test("checks size and rejects directory links in the report path", () => {
  const repo = fixture();
  try {
    const external = join(repo.root, "external");
    mkdirSync(external);
    writeFileSync(join(external, "data.tap"), tap);
    symlinkSync(external, join(repo.cwd, "linked"), process.platform === "win32" ? "junction" : "dir");
    expect(() => readContainedRegularFile(repo.cwd, repo.cwd, "linked/data.tap")).toThrow();
    const file = openSync(join(repo.cwd, "large.tap"), "w");
    try {
      ftruncateSync(file, 16 * 1024 * 1024);
      expect(readContainedRegularFile(repo.cwd, repo.cwd, "large.tap")).toHaveLength(16 * 1024 * 1024);
      ftruncateSync(file, 16 * 1024 * 1024 + 1);
    } finally {
      closeSync(file);
    }
    expect(() => readContainedRegularFile(repo.cwd, repo.cwd, "large.tap")).toThrow("size limit");
  } finally {
    repo.close();
  }
});

test("rejects a report symlink", async ({ skip }) => {
  const repo = fixture({ "report.cjs": 'require("node:fs").writeFileSync("marker","1");\n' });
  try {
    const outside = join(repo.root, "outside.tap");
    writeFileSync(outside, tap);
    repo.write("inside.tap", tap);
    try {
      symlinkSync(join(repo.cwd, "inside.tap"), join(repo.cwd, "report.tap"), "file");
      symlinkSync(outside, join(repo.cwd, "external.tap"), "file");
    } catch (error) {
      if (process.platform === "win32" && (error as NodeJS.ErrnoException).code === "EPERM")
        skip();
      throw error;
    }
    expect(() => readContainedRegularFile(repo.cwd, repo.cwd, "report.tap")).toThrow("regular file");
    expect(() => readContainedRegularFile(repo.cwd, repo.cwd, "external.tap")).toThrow("escapes repository");
    const results = await execute({ timeoutMs: 5000, allowlist: [],
      gates: [{ name: "test", category: "test", cmd: "node report.cjs", reportPath: "report.tap", reportFormat: "tap" }],
    }, false, false, [], repo.cwd);
    expect(results[0]).toMatchObject({ attempts: 0, exit: null, failureKind: "spawn_error" });
    expect(existsSync(join(repo.cwd, "marker"))).toBe(false);
  } finally {
    repo.close();
  }
});

test("preflight rejection records zero spawn attempts", async () => {
  const repo = fixture();
  try {
    const result = await execute({
      timeoutMs: 5000,
      allowlist: [],
      gates: [{ name: "test", category: "test", cmd: "node --version", reportPath: "../outside.xml" }],
    }, false, false, [], repo.cwd);
    expect(result).toMatchObject([{ attempts: 0, failureKind: "spawn_error", exit: null }]);
    expect(result[0].error).toContain("Unsafe relative path");
  } finally {
    repo.close();
  }
});

vi.mock("node:fs", async (original) => {
  const actual = await original<typeof fs>();
  return { ...actual, fstatSync: vi.fn(actual.fstatSync), openSync: vi.fn(actual.openSync),
    readSync: vi.fn(actual.readSync), closeSync: vi.fn(actual.closeSync) };
});
afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); });

test("F1 hashes raw TAP comment bytes with equal timestamps", async () => {
  const repo = fixture();
  try {
    const file = join(repo.cwd, "report.tap");
    const time = new Date("2026-01-01T00:00:00Z");
    writeFileSync(file, Buffer.concat([Buffer.from(tap + "# "), Buffer.from([0x80, 10])]));
    utimesSync(file, time, time);
    const before = statSync(file).mtimeMs;
    const digest = () => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    const originalHash = digest();
    repo.write("update.cjs", `const fs=require("node:fs"), p="report.tap", b=fs.readFileSync(p);
      b[b.length-2]=0x81; fs.writeFileSync(p,b); fs.utimesSync(p,new Date(${+time}),new Date(${+time}));`);
    expect(await run("test", "node update.cjs", 5000, false, false, "test", undefined,
      { cwd: repo.cwd, repoRoot: repo.cwd, reportPath: "report.tap", reportFormat: "tap" }))
      .toMatchObject({ exit: 0, testsRan: 1, testsPassed: 1 });
    expect(statSync(file).mtimeMs).toBe(before);
    expect(digest()).not.toBe(originalHash);
  } finally { repo.close(); }
});

test("F2 baseline retains only descriptor metadata and raw hash", () => {
  const repo = fixture({ "report.tap": tap });
  try {
    const st = statSync(join(repo.cwd, "report.tap"));
    st.mtimeMs = 123;
    vi.mocked(fs.fstatSync).mockReturnValueOnce(st).mockReturnValueOnce(st);
    const decode = vi.spyOn(Buffer.prototype, "toString");
    const signature = runner.reportSignature(repo.cwd, repo.cwd, "report.tap", false);
    expect(decode.mock.calls.filter(([encoding]) => encoding === "utf8")).toHaveLength(0);
    expect(signature).toEqual({ exists: true, mtimeMs: 123, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
  } finally { repo.close(); }
});

test.each(["EOF", "size", "mtime"])("F2 rejects %s during read and closes fd", (mode) => {
  const repo = fixture({ "report.tap": tap });
  try {
    const file = join(repo.cwd, "report.tap");
    const start = statSync(file), end = statSync(file);
    if (mode === "EOF") vi.mocked(fs.readSync).mockReturnValueOnce(0);
    else {
      if (mode === "size") end.size++;
      else end.mtimeMs++;
      vi.mocked(fs.fstatSync).mockReturnValueOnce(start).mockReturnValueOnce(end);
    }
    expect(() => readContainedRegularFile(repo.cwd, repo.cwd, "report.tap")).toThrow();
    expect(fs.closeSync).toHaveBeenCalledWith(vi.mocked(fs.openSync).mock.results.at(-1)?.value);
  } finally { repo.close(); }
});

test.each(["EACCES", "EIO", "ENOENT", "oversized"])("F3 blocks spawn on %s after lookup", async (mode) => {
  const repo = fixture({ "report.tap": tap, "marker.cjs": 'require("node:fs").writeFileSync("marker","1")' });
  try {
    if (mode === "oversized") fs.truncateSync(join(repo.cwd, "report.tap"), 16*1024*1024+1);
    else vi.mocked(fs.openSync).mockImplementationOnce(() => { throw Object.assign(Error(mode), {code:mode}); });
    const result = await execute({ timeoutMs: 5000, allowlist: [],
      gates: [{ name: "test", category: "test", cmd: "node marker.cjs", reportPath: "report.tap", reportFormat: "tap" }],
    }, false, false, [], repo.cwd);
    expect(result[0]).toMatchObject({ attempts: 0, exit: null, failureKind: "spawn_error" });
    expect(existsSync(join(repo.cwd, "marker"))).toBe(false);
  } finally { repo.close(); }
});

test("F4 accepts a deterministic rewrite with a newer mtime", async () => {
  const repo = fixture({
    "report.tap": tap,
    "rewrite.cjs": `require("node:fs").writeFileSync("report.tap", ${JSON.stringify(tap)});`,
  });
  try {
    const file = join(repo.cwd, "report.tap");
    const baseline = new Date("2000-01-01T00:00:00Z");
    utimesSync(file, baseline, baseline);
    const result = await run("test", "node rewrite.cjs", 5000, false, false, "test", undefined,
      { cwd: repo.cwd, repoRoot: repo.cwd, reportPath: "report.tap", reportFormat: "tap" });
    expect(statSync(file).mtimeMs).toBeGreaterThan(baseline.getTime());
    expect(result).toMatchObject({ exit: 0, testsRan: 1, testsPassed: 1 });
  } finally { repo.close(); }
});

test.each(["unchanged", "missing", "invalid"])("F4 rejects %s report evidence", async (mode) => {
  const repo = fixture();
  try {
    if (mode !== "invalid") repo.write("report.tap", tap);
    const action = mode === "unchanged" ? ''
      : mode === "missing" ? 'fs.unlinkSync(p)' : 'fs.writeFileSync(p,"no results")';
    repo.write("post.cjs", `const fs=require("node:fs"),p="report.tap"; ${action}; console.log("# tests 1\\n# pass 1\\n# fail 0");`);
    const result = await run("test", "node post.cjs", 5000, false, false, "test", undefined,
      { cwd: repo.cwd, repoRoot: repo.cwd, reportPath: "report.tap", reportFormat: "tap" });
    expect(result.error).toBe(mode === "unchanged" ? "STALE_REPORT_FILE" : "UNVERIFIED_TEST_OUTPUT");
    expect(result.testsPassed ?? 0).toBe(0);
  } finally { repo.close(); }
});
