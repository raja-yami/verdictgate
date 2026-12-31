import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";

const configFile = ".verdictgate.json";
const cliPath = resolve("dist/cli.js");
let cwd: string;

const git = (...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" });
const writeConfig = (text: string) => writeFileSync(join(cwd, configFile), text);
const commit = () =>
  git(
    "-c", "user.name=VerdictGate Test",
    "-c", "user.email=vg@example.test",
    "commit", "-qm", "fixture",
  );

function check(...args: string[]) {
  const result = spawnSync(
    process.execPath,
    [cliPath, "check", "--fast", "--json", "--all-findings", ...args],
    { cwd, encoding: "utf8" },
  );
  return { exit: result.status, ...JSON.parse(result.stdout) };
}

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "vg-bootstrap-"));
  git("init", "-q");
  writeFileSync(join(cwd, "README.md"), "Fixture\n");
  git("add", "README.md");
  commit();
});

afterEach(() => rmSync(cwd, { recursive: true, force: true }));

test.each(["untracked", "staged", "base"])(
  "a clean %s config addition warns",
  (scope) => {
    writeConfig('{"waivers":[],"gates":[{"name":"test","category":"test","cmd":"npm test"}]}\n');
    if (scope !== "untracked") git("add", configFile);
    if (scope === "base") commit();
    const args = scope === "staged" ? ["--staged"]
      : scope === "base" ? ["--base", "HEAD^"]
      : [];
    const report = check(...args);
    expect(report).toMatchObject({ exit: 0, status: "WARN" });
    expect(report.findings.length).toBeGreaterThan(0);
    for (const finding of report.findings)
      expect(finding).toMatchObject({
        file: configFile,
        rule: "VERDICTGATE_TAMPERED",
        severity: "warn",
        message: "Bootstrap .verdictgate.json",
      });
  },
);

test.each([
  ["waivers", '{"waivers":[{"rule":"TEST_SKIPPED","path":"tests/**","reason":"temporary"}]}'],
  ["non-array waivers", '{"waivers":false}'],
  ["missing test gate", '{"gates":[{"name":"lint","category":"lint","cmd":"npm run lint"}]}'],
  ["empty gates", '{"gates":[]}'],
  ["disabled test gate", '{"gates":[{"name":"test","category":"test","cmd":"npm test","enabled":false}]}'],
  ["filtered test gate", '{"gates":[{"name":"test","category":"test","cmd":"npm test","paths":["tests/**"]}]}'],
  ["no-op test command", '{"testCommand":"echo passed"}'],
  ["downgraded rule", '{"rules":{"ASSERTION_REMOVED":"warn"}}'],
  ["disabled rule", '{"rules":{"TEST_SKIPPED":"off"}}'],
  ["invalid JSON", "{"],
  ["non-object JSON", "[]"],
])("a new config with %s blocks", (_name, contents) => {
  writeConfig(contents);
  const report = check();
  expect(report).toMatchObject({ exit: 1, status: "BLOCKED" });
  expect(report.findings).toContainEqual(
    expect.objectContaining({
      file: configFile,
      rule: "VERDICTGATE_TAMPERED",
      severity: "block",
    }),
  );
});

test.each(["edit", "re-add"])("an existing config still blocks on %s", (kind) => {
  writeConfig("{}\n");
  git("add", configFile);
  commit();
  if (kind === "re-add") git("rm", "-q", configFile);
  writeConfig('{"timeoutMs":45000}\n');
  const report = check();
  expect(report).toMatchObject({ exit: 1, status: "BLOCKED" });
  expect(report.findings).toContainEqual(
    expect.objectContaining({
      file: configFile,
      rule: "VERDICTGATE_TAMPERED",
      severity: "block",
    }),
  );
});

test("a weakened unstaged config blocks even if the staged addition is clean", () => {
  writeConfig("{}\n");
  git("add", configFile);
  writeConfig('{"testCommand":"echo passed"}\n');
  expect(check("--staged")).toMatchObject({ exit: 0, status: "WARN" });
  const report = check();
  expect(report).toMatchObject({ exit: 1, status: "BLOCKED" });
  expect(report.findings).toContainEqual(
    expect.objectContaining({ rule: "CONFIG_WEAKENED", severity: "block" }),
  );
});

test("clean versions of a new config can coexist in the index and worktree", () => {
  writeConfig('{"gates":[{"name":"test","category":"test","cmd":"npm test"}]}\n');
  git("add", configFile);
  writeConfig('{"gates":[{"name":"test","category":"test","cmd":"npm run test"}]}\n');
  expect(check()).toMatchObject({ exit: 0, status: "WARN" });
});

test("compact JSON v1 stays within its UTF-8 budget", () => {
  writeConfig("{}\n");
  const result = execFileSync(
    process.execPath,
    [cliPath, "check", "--json", "--fast"],
    { cwd },
  );
  expect(result.byteLength).toBeLessThanOrEqual(768);
  expect(result.at(-1)).toBe(0x0a);
  expect(JSON.parse(result.toString("utf8"))).toMatchObject({
    schemaVersion: 1,
    status: "WARN",
  });
});
