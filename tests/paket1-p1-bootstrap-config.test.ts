import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { validateConfigData } from "../src/config";
import { isBootstrapVerdictConfig } from "../src/scanner/rules/anti-tamper";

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

describe("W4 unit: validateConfigData", () => {
  test("does not mutate gate name on original raw object", () => {
    const raw = {
      gates: [{ name: "  unit-test  ", category: "test", cmd: "npm test" }],
    };
    const cfg = validateConfigData(raw);
    expect(raw.gates[0].name).toBe("  unit-test  ");
    expect(cfg.gates?.[0].name).toBe("unit-test");
  });

  test("rejects NaN for maxBinaryBytes and timeoutMs", () => {
    expect(() =>
      validateConfigData({ hygiene: { maxBinaryBytes: Number.NaN } }),
    ).toThrow();
    expect(() =>
      validateConfigData({ timeoutMs: Number.NaN }),
    ).toThrow();
  });

  test("preserves loader contract for values disallowed only in bootstrap", () => {
    expect(() =>
      validateConfigData({
        allowlist: ["tests/fixtures/**"],
        allowedLintDisables: ["no-console"],
        waivers: [
          {
            rule: "TEST_SKIPPED",
            path: "tests/**",
            reason: "temporary fixture",
          },
        ],
        hygiene: { maxBinaryBytes: 0 },
        manifest: { enforce: false, scope: "selected" },
        coverage: { requireChangedPackages: false },
        requiredGates: [],
      }),
    ).not.toThrow();
  });
});

describe("W4 unit: isBootstrapVerdictConfig", () => {
  test("P1-01/P1-14: rejects semantic keys including false, null, and case variations", () => {
    for (const json of [
      '{"semantic":true}',
      '{"semantic":false}',
      '{"semantic":null}',
      '{"semanticProvider":"openai"}',
      '{"Semantic":true}',
      '{"SEMANTIC_PROVIDER":"anthropic"}',
    ]) {
      expect(isBootstrapVerdictConfig(json), json).toBe(false);
    }
  });

  test("P1-02/P1-03/P1-04/P1-15: rejects unsafe sibling gate in either order", () => {
    const goodTest = { name: "test", category: "test", cmd: "npm test" };
    const badGates = [
      { name: "extra", category: "lint", cmd: "npm run lint", enabled: false, paths: ["src/**"] },
      { name: "extra", category: "lint", cmd: "npm run lint", paths: ["never/**"] },
      { name: "extra", category: "lint", cmd: "npm run lint", packages: ["pkg-a"] },
      { name: "extra", category: "lint", cmd: "npm run lint", disabled: true },
      { name: "extra", category: "lint", cmd: 'node -e "console.log(\'ok\')"' },
      { name: "extra", category: "lint", cmd: 'node --eval="console.log(\'ok\')"' },
    ];
    for (const bad of badGates) {
      expect(isBootstrapVerdictConfig(JSON.stringify({ gates: [goodTest, bad] }))).toBe(false);
      expect(isBootstrapVerdictConfig(JSON.stringify({ gates: [bad, goodTest] }))).toBe(false);
    }
    expect(
      isBootstrapVerdictConfig(
        JSON.stringify({
          gates: [
            goodTest,
            { name: "lint", category: "lint", cmd: "npm run lint" },
          ],
        }),
      ),
    ).toBe(true);
  });

  test("P1-05/P1-06/P1-07: enforces hygiene, manifest, coverage, and requiredGates bounds", () => {
    for (const badBytes of ["-1", "0", "1.5", "1e400", "524289"]) {
      expect(
        isBootstrapVerdictConfig(`{"hygiene":{"maxBinaryBytes":${badBytes}}}`),
        badBytes,
      ).toBe(false);
    }
    expect(isBootstrapVerdictConfig('{"hygiene":{"maxBinaryBytes":1}}')).toBe(true);
    expect(isBootstrapVerdictConfig('{"hygiene":{"maxBinaryBytes":524288}}')).toBe(true);

    expect(isBootstrapVerdictConfig('{"manifest":{"enforce":false}}')).toBe(false);
    expect(isBootstrapVerdictConfig('{"manifest":{"scope":"selected"}}')).toBe(false);
    expect(isBootstrapVerdictConfig('{"manifest":{"enforce":true,"scope":"global"}}')).toBe(true);

    expect(isBootstrapVerdictConfig('{"coverage":{"requireChangedPackages":false}}')).toBe(false);
    expect(isBootstrapVerdictConfig('{"requiredGates":[]}')).toBe(false);
    expect(
      isBootstrapVerdictConfig('{"coverage":{"requireChangedPackages":false},"requiredGates":[]}'),
    ).toBe(false);
    expect(isBootstrapVerdictConfig('{"requiredGates":["lint"]}')).toBe(false);
    expect(isBootstrapVerdictConfig('{"requiredGates":["test"]}')).toBe(true);
  });

  test("P1-08/P1-10: validates schema, timeoutMs, testCommand, lists, rules, and gates", () => {
    expect(isBootstrapVerdictConfig("{}")).toBe(true);
    expect(isBootstrapVerdictConfig('{"unknownKey":1}')).toBe(false);

    for (const badTimeout of ["-10", "0", "2147483648", "1.5", '"1000"']) {
      expect(isBootstrapVerdictConfig(`{"timeoutMs":${badTimeout}}`), badTimeout).toBe(false);
    }
    expect(isBootstrapVerdictConfig('{"timeoutMs":1}')).toBe(true);
    expect(isBootstrapVerdictConfig('{"timeoutMs":2147483647}')).toBe(true);

    for (const badCmd of ['"   "', "123", "null", '"node -e \\"process.exit(0)\\""', '"node --eval=\\"1\\""']) {
      expect(isBootstrapVerdictConfig(`{"testCommand":${badCmd}}`), badCmd).toBe(false);
    }

    for (const key of ["allowlist", "allowedLintDisables"]) {
      for (const badList of ['"tests/**"', "[123]", '[" "]', '["tests/**"]']) {
        expect(isBootstrapVerdictConfig(`{"${key}":${badList}}`), `${key}:${badList}`).toBe(false);
      }
      expect(isBootstrapVerdictConfig(`{"${key}":[]}`), `${key}:[]`).toBe(true);
    }

    expect(isBootstrapVerdictConfig('{"rules":{"UNKNOWN_RULE":"block"}}')).toBe(false);
    expect(isBootstrapVerdictConfig('{"rules":{"ASSERTION_REMOVED":"warn"}}')).toBe(false);
    expect(isBootstrapVerdictConfig('{"rules":{"NO_TEST_GATE":"off"}}')).toBe(false);
    expect(isBootstrapVerdictConfig('{"rules":{"NO_TEST_GATE":"warn"}}')).toBe(true);
    expect(isBootstrapVerdictConfig('{"rules":{"NO_TEST_GATE":"block"}}')).toBe(true);

    expect(
      isBootstrapVerdictConfig(
        JSON.stringify({
          gates: [
            { name: "Test", category: "test", cmd: "npm test" },
            { name: " test ", category: "lint", cmd: "npm run lint" },
          ],
        }),
      ),
    ).toBe(false);
  });
});

describe("W4 CLI integration", () => {
  test("P1-14: illegal staged config blocks even when worktree config is clean", () => {
    writeConfig('{"semantic":true}\n');
    git("add", configFile);
    writeConfig("{}\n");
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

  test.each([
    ["P1-01 semantic", '{"semantic":false}\n'],
    ["P1-02 enabled:false sibling", '{"gates":[{"name":"test","category":"test","cmd":"npm test"},{"name":"lint","category":"lint","cmd":"npm run lint","enabled":false,"paths":["src/**"]}]}\n'],
    ["P1-03 paths filter sibling", '{"gates":[{"name":"test","category":"test","cmd":"npm test"},{"name":"lint","category":"lint","cmd":"npm run lint","paths":["never/**"]}]}\n'],
    ["P1-04 disabled:true sibling", '{"gates":[{"name":"test","category":"test","cmd":"npm test"},{"name":"lint","category":"lint","cmd":"npm run lint","disabled":true}]}\n'],
    ["P1-15 node -e lint sibling", '{"gates":[{"name":"test","category":"test","cmd":"npm test"},{"name":"lint","category":"lint","cmd":"node -e \\"console.log(\'ok\')\\""}]}\n'],
    ["P1-05 maxBinaryBytes -1", '{"hygiene":{"maxBinaryBytes":-1}}\n'],
    ["P1-05 maxBinaryBytes 0", '{"hygiene":{"maxBinaryBytes":0}}\n'],
    ["P1-05 maxBinaryBytes 1.5", '{"hygiene":{"maxBinaryBytes":1.5}}\n'],
    ["P1-05 maxBinaryBytes 1e400", '{"hygiene":{"maxBinaryBytes":1e400}}\n'],
    ["P1-05 maxBinaryBytes 524289", '{"hygiene":{"maxBinaryBytes":524289}}\n'],
    ["P1-06 manifest.enforce=false", '{"manifest":{"enforce":false}}\n'],
    ["P1-06 manifest.scope=selected", '{"manifest":{"scope":"selected"}}\n'],
    ["P1-07 coverage.requireChangedPackages=false", '{"coverage":{"requireChangedPackages":false}}\n'],
    ["P1-07 requiredGates=[]", '{"requiredGates":[]}\n'],
    ["P1-08 unknownKey", '{"unknownKey":true}\n'],
    ["P1-08 timeoutMs 0", '{"timeoutMs":0}\n'],
    ["P1-08 timeoutMs 2147483648", '{"timeoutMs":2147483648}\n'],
    ["P1-08 testCommand whitespace", '{"testCommand":"   "}\n'],
    ["P1-08 allowlist non-empty", '{"allowlist":["tests/**"]}\n'],
    ["P1-08 allowedLintDisables non-empty", '{"allowedLintDisables":["no-console"]}\n'],
    ["P1-10 duplicate gate names", '{"gates":[{"name":"test","category":"test","cmd":"npm test"},{"name":" test ","category":"lint","cmd":"npm run lint"}]}\n'],
  ])("CLI blocks %s", (_name, contents) => {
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

  test.each([
    ["P1-05 maxBinaryBytes 1", '{"hygiene":{"maxBinaryBytes":1}}\n'],
    ["P1-05 maxBinaryBytes 524288", '{"hygiene":{"maxBinaryBytes":524288}}\n'],
    ["P1-15 valid test + lint gates", '{"gates":[{"name":"test","category":"test","cmd":"npm test"},{"name":"lint","category":"lint","cmd":"npm run lint"}]}\n'],
  ])("CLI warns cleanly on %s", (_name, contents) => {
    writeConfig(contents);
    const report = check();
    expect(report).toMatchObject({ exit: 0, status: "WARN" });
    expect(report.findings).toContainEqual(
      expect.objectContaining({
        file: configFile,
        rule: "VERDICTGATE_TAMPERED",
        severity: "warn",
      }),
    );
  });
});
