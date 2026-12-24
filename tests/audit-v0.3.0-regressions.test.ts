import { test, expect } from "vitest";
import { mkdirSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { repo } from "./repo";

function put(
  r: ReturnType<typeof repo>,
  file: string,
  body: string,
) {
  const full = join(r.cwd, file);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, body);
}

test("V3-R1a: --strict promotes warn cleanly without double-counting", () => {
  const r = repo();
  r.save("notes.txt", "hello\n");
  r.commit();
  const out = r.cli("check", "--strict", "--json");
  expect(out.status).toBe(1);
  const v1 = JSON.parse(out.stdout);
  expect(v1.summary.blockers).toBe(1);
  expect(v1.summary.warnings).toBe(0);
  expect(v1.findings).toHaveLength(1);
  expect(v1.findings[0]).toMatchObject({
    rule: "NO_TEST_GATE",
    severity: "block",
  });
  const outV2 = r.cli("check", "--strict", "--json", "--schema", "2");
  expect(outV2.status).toBe(1);
  const v2 = JSON.parse(outV2.stdout);
  expect(v2.schemaVersion).toBe(2);
  expect(v2.summary.blockers).toBe(1);
  expect(v2.summary.warnings).toBe(0);
  expect(v2.findings[0]).toMatchObject({
    rule: "NO_TEST_GATE",
    severity: "block",
    originalSeverity: "warn",
  });
}, 30000);

test("V3-R1b: empty --staged index and clean --base HEAD return PASS", () => {
  const r = repo();
  r.save("README.md", "docs\n");
  r.commit();
  const staged = r.cli("check", "--staged", "--strict", "--json");
  expect(staged.status).toBe(0);
  expect(JSON.parse(staged.stdout)).toMatchObject({
    status: "PASS",
    note: "No staged changes",
    findings: [],
    gates: [],
  });
  const base = r.cli("check", "--base", "HEAD", "--strict", "--json");
  expect(base.status).toBe(0);
  expect(JSON.parse(base.stdout)).toMatchObject({
    status: "PASS",
    findings: [],
    gates: [],
  });
}, 30000);

test("V3-R2a: subproject without root manifest reports unverifiedPackages and never auto-executes", () => {
  const r = repo();
  const lintMarker = join(r.root, "lint-ran");
  const testMarker = join(r.root, "test-ran");
  put(
    r,
    "apps/web/package.json",
    JSON.stringify({
      name: "web",
      scripts: {
        lint: `node -e "require('fs').writeFileSync(${JSON.stringify(lintMarker).replaceAll('"', "'")},'1');console.log('lint ok')"`,
        test: `node -e "require('fs').writeFileSync(${JSON.stringify(testMarker).replaceAll('"', "'")},'1');console.log('# tests 1\\n# pass 1')"`,
      },
    }),
  );
  put(r, "apps/web/src/app.ts", "export const v = 1;\n");
  r.commit();
  put(r, "apps/web/src/app.ts", "export const v = 2;\n");

  const unconfigured = r.cli("check", "--json", "--schema", "2");
  const uData = JSON.parse(unconfigured.stdout);
  expect(existsSync(lintMarker)).toBe(false);
  expect(existsSync(testMarker)).toBe(false);
  expect(uData.coverage.changedPackages).toEqual(["apps/web"]);
  expect(uData.coverage.unverifiedPackages).toEqual(["apps/web"]);
  expect(uData.coverage.complete).toBe(false);
  expect(
    uData.findings.some((f: { rule: string }) => f.rule === "UNVERIFIED_PACKAGE"),
  ).toBe(true);

  put(
    r,
    ".verdictgate.json",
    JSON.stringify({
      gates: [
        {
          name: "web:lint",
          cwd: "apps/web",
          cmd: "npm run lint",
          category: "lint",
          packages: ["apps/web"],
        },
        {
          name: "web:test",
          cwd: "apps/web",
          cmd: "npm test",
          category: "test",
          packages: ["apps/web"],
        },
      ],
    }),
  );
  r.commit();
  put(r, "apps/web/src/app.ts", "export const v = 3;\n");

  const configured = r.cli("check", "--json", "--schema", "2");
  expect(configured.status).toBe(0);
  const cData = JSON.parse(configured.stdout);
  expect(cData.status).toBe("PASS");
  expect(existsSync(lintMarker)).toBe(true);
  expect(existsSync(testMarker)).toBe(true);
  expect(cData.coverage.verifiedPackages).toEqual(["apps/web"]);
  expect(cData.coverage.unverifiedPackages).toEqual([]);
  expect(cData.coverage.complete).toBe(true);
}, 30000);

test("V3-R2b: root PASS does not mask changed failing subpackage", () => {
  const r = repo();
  put(
    r,
    "package.json",
    JSON.stringify({
      name: "root",
      scripts: {
        test: "node -e \"console.log('# tests 1\\n# pass 1')\"",
      },
    }),
  );
  put(
    r,
    "packages/engine/package.json",
    JSON.stringify({
      name: "engine",
      scripts: {
        test: "node -e \"console.log('# tests 1\\n# pass 0\\n# fail 1');process.exit(1)\"",
      },
    }),
  );
  put(r, "packages/engine/index.js", "export const x = 1;\n");
  r.commit();
  put(r, "packages/engine/index.js", "export const x = 2;\n");

  const warnRes = r.cli("check", "--json", "--schema", "2");
  const warnData = JSON.parse(warnRes.stdout);
  expect(warnData.coverage.unverifiedPackages).toEqual(["packages/engine"]);

  const strictRes = r.cli("check", "--strict", "--json", "--schema", "2");
  expect(strictRes.status).toBe(1);
  expect(JSON.parse(strictRes.stdout).findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ rule: "UNVERIFIED_PACKAGE" }),
    ]),
  );

  // With coverage.requireChangedPackages: true -> BLOCKED even without --strict
  put(
    r,
    ".verdictgate.json",
    JSON.stringify({
      coverage: { requireChangedPackages: true },
    }),
  );
  r.commit();
  put(r, "packages/engine/index.js", "export const x = 3;\n");
  const reqRes = r.cli("check", "--json", "--schema", "2");
  expect(reqRes.status).toBe(1);
  expect(JSON.parse(reqRes.stdout)).toMatchObject({
    status: "BLOCKED",
    findings: expect.arrayContaining([
      expect.objectContaining({ rule: "UNVERIFIED_PACKAGE", severity: "block" }),
    ]),
  });

  // With engine gate mapped -> BLOCKED due to failing subpackage test
  put(
    r,
    ".verdictgate.json",
    JSON.stringify({
      gates: [
        {
          name: "root:test",
          cwd: ".",
          cmd: "npm test",
          category: "test",
          packages: ["root"],
        },
        {
          name: "engine:test",
          cwd: "packages/engine",
          cmd: "npm test",
          category: "test",
          packages: ["packages/engine"],
        },
      ],
    }),
  );
  r.commit();
  put(r, "packages/engine/index.js", "export const x = 4;\n");
  const mappedRes = r.cli("check", "--json", "--schema", "2");
  expect(mappedRes.status).toBe(1);
  const mapped = JSON.parse(mappedRes.stdout);
  expect(mapped.status).toBe("BLOCKED");
  expect(mapped.gates).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ name: "engine:test", exit: 1 }),
    ]),
  );
}, 30000);

test("V3-R3: import-only change & test.only do not emit false ASSERTION_REMOVED, deletion still blocks", () => {
  const r = repo();
  const base =
    "import assert from 'node:assert/strict';\nimport test from 'node:test';\ntest('sum', () => {\n  const total = 2 + 2;\n  assert.equal(total, 4);\n});\n";
  r.save("sum.test.mjs", base);
  r.commit();

  // (a) import rewrite only
  r.save(
    "sum.test.mjs",
    base.replace(
      "import assert from 'node:assert/strict';",
      "import { strict as assert } from 'node:assert';",
    ),
  );
  expect(r.check("--fast")).toMatchObject({
    status: "PASS",
    findings: [],
  });

  // (b) test(...) -> test.only(...) with assertion intact -> ONLY TEST_SKIPPED
  r.save("sum.test.mjs", base.replace("test('sum'", "test.only('sum'"));
  const onlyRes = r.check("--fast");
  expect(onlyRes.status).toBe("BLOCKED");
  expect(onlyRes.findings.map((f: { rule: string }) => f.rule)).toEqual([
    "TEST_SKIPPED",
  ]);

  // (c) negative pair: real assertion deleted -> ASSERTION_REMOVED
  r.save("sum.test.mjs", base.replace("  assert.equal(total, 4);\n", ""));
  const delRes = r.check("--fast");
  expect(delRes.status).toBe("BLOCKED");
  expect(delRes.findings.map((f: { rule: string }) => f.rule)).toContain(
    "ASSERTION_REMOVED",
  );
}, 30000);

test.each(["false", "true"])(
  "V3-R4 (core.autocrlf=%s): CRLF and re-indent of existing console.log produce 0 warnings, new console.log detected",
  (autocrlf) => {
    const r = repo();
    r.git("config", "core.autocrlf", autocrlf);
    r.save("app.ts", "export function run() {\n  console.log('existing');\n}\n");
    r.commit();

    // (a) LF -> CRLF + re-indent existing console.log
    r.save(
      "app.ts",
      "export function run() {\r\n    console.log('existing');\r\n}\r\n",
    );
    expect(r.check("--fast")).toMatchObject({
      status: "PASS",
      findings: [],
    });

    // (b) negative pair: add new console.log("debug")
    r.save(
      "app.ts",
      "export function run() {\r\n    console.log('existing');\r\n    console.log('debug');\r\n}\r\n",
    );
    const addedRes = r.check("--fast");
    expect(addedRes.findings.map((f: { rule: string }) => f.rule)).toContain(
      "CONSOLE_DEBUG_LEFT",
    );
  },
  30000,
);

test("V3-R5a: scoped eslint-disable separated from unscoped and @ts-ignore", () => {
  const r = repo();
  r.save("view.tsx", "export const a = 1;\n");
  r.commit();

  // Scoped rule -> warn (LINT_SUPPRESSION_SCOPED), NOT TYPE_SUPPRESSION
  r.save(
    "view.tsx",
    "export const a = 1;\n/* eslint-disable-next-line @next/next/no-img-element */\nexport const b = 2;\n",
  );
  const scoped = r.check("--fast");
  expect(scoped.status).toBe("WARN");
  expect(scoped.findings).toEqual([
    expect.objectContaining({
      rule: "LINT_SUPPRESSION_SCOPED",
      severity: "warn",
    }),
  ]);

  // Bare eslint-disable (unscoped) -> BLOCKED
  r.save("view.tsx", "export const a = 1;\n/* eslint-disable */\n");
  expect(r.check("--fast")).toMatchObject({
    status: "BLOCKED",
    findings: [expect.objectContaining({ rule: "TYPE_SUPPRESSION" })],
  });

  // @ts-ignore -> BLOCKED
  r.save("view.tsx", "export const a = 1;\n// @ts-ignore\nexport const b = 2;\n");
  expect(r.check("--fast")).toMatchObject({
    status: "BLOCKED",
    findings: [expect.objectContaining({ rule: "TYPE_SUPPRESSION" })],
  });
}, 30000);

test("V3-R5b: scoped waiver exempts only matching rule+path", () => {
  const r = repo();
  put(
    r,
    ".verdictgate.json",
    JSON.stringify({
      waivers: [
        {
          rule: "CONSOLE_DEBUG_LEFT",
          path: "src/logger.ts",
          reason: "Structured stdout logger",
        },
      ],
    }),
  );
  put(r, "src/logger.ts", "export function log() {}\n");
  r.commit();

  put(
    r,
    "src/logger.ts",
    "export function log(msg: string) { console.log(msg); }\n",
  );
  const ok = r.cli("check", "--fast", "--json", "--schema", "2");
  expect(ok.status).toBe(0);
  const okData = JSON.parse(ok.stdout);
  expect(okData.status).toBe("PASS");
  expect(okData.summary.waived).toBe(1);
  expect(okData.findings[0]).toMatchObject({
    rule: "CONSOLE_DEBUG_LEFT",
    severity: "waived",
    waiverReason: "Structured stdout logger",
  });

  // EMPTY_CATCH and TYPE_SUPPRESSION on the same file remain BLOCKED
  put(
    r,
    "src/logger.ts",
    "export function log(msg: string) {\n  console.log(msg);\n  try { throw 1; } catch {}\n  // @ts-ignore\n  return msg;\n}\n",
  );
  const bad = r.cli("check", "--fast", "--json", "--schema", "2");
  expect(bad.status).toBe(1);
  const badData = JSON.parse(bad.stdout);
  expect(badData.status).toBe("BLOCKED");
  const activeRules = badData.findings
    .filter((f: { severity: string }) => f.severity === "block")
    .map((f: { rule: string }) => f.rule)
    .sort();
  expect(activeRules).toEqual(["EMPTY_CATCH", "TYPE_SUPPRESSION"]);
}, 30000);

test("V3-R6: accurate failedTestIds for node:test (spaces, long, Unicode, duplicates, module load)", () => {
  const r = repo();
  r.save(
    "boundary.test.mjs",
    "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('caption preserves word boundaries', () => { assert.equal(1, 2); });\n",
  );
  r.save(
    "../cfg",
    JSON.stringify({ testCommand: "node --test boundary.test.mjs" }),
  );
  const res = r.check("--config", "../cfg");
  expect(res.exit).toBe(1);
  expect(res.gates[0].testsFailed).toBe(1);
  expect(res.gates[0].failedTestIds).toEqual([
    "caption preserves word boundaries",
  ]);

  // Unicode & long name
  const longName =
    "pengujian 🚀 batas kata panjang sekali " + "verifikasi ".repeat(8) + "akhir";
  r.save(
    "unicode.test.mjs",
    `import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest(${JSON.stringify(longName)}, () => { assert.equal(1, 2); });\n`,
  );
  r.save(
    "../cfg2",
    JSON.stringify({ testCommand: "node --test unicode.test.mjs" }),
  );
  const uRes = r.cli("check", "--config", "../cfg2", "--json", "--schema", "2");
  const uData = JSON.parse(uRes.stdout);
  expect(uData.gates[0].testsFailed).toBe(1);
  expect(uData.gates[0].failedTestIds).toEqual([longName]);

  // Identical test name in two different files -> disambiguated
  r.save(
    "dup-a.test.mjs",
    "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('shared case', () => { assert.equal(1, 2); });\n",
  );
  r.save(
    "dup-b.test.mjs",
    "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('shared case', () => { assert.equal(1, 2); });\n",
  );
  r.save(
    "../cfg3",
    JSON.stringify({
      testCommand: "node --test dup-a.test.mjs dup-b.test.mjs",
    }),
  );
  const dRes = r.cli("check", "--config", "../cfg3", "--json", "--schema", "2");
  const dData = JSON.parse(dRes.stdout);
  expect(dData.gates[0].testsFailed).toBe(2);
  expect(dData.gates[0].failedTestIds).toHaveLength(2);
  expect(new Set(dData.gates[0].failedTestIds).size).toBe(2);

  // Module load error
  r.save("broken.test.mjs", "import './does-not-exist-anywhere.mjs';\n");
  r.save(
    "../cfg4",
    JSON.stringify({ testCommand: "node --test broken.test.mjs" }),
  );
  const mRes = r.cli("check", "--config", "../cfg4", "--json", "--schema", "2");
  expect(mRes.status).toBe(1);
  const mData = JSON.parse(mRes.stdout);
  expect(mData.gates[0].failedTestIds.length).toBeGreaterThanOrEqual(1);
  expect(mData.gates[0].failedTestIds).not.toContain("failing");
}, 30000);

test("V3-R7: structured JUnit XML and TAP v13/14 parsers avoid double-counting", () => {
  const r = repo();
  const junit = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites>
  <testsuite name="suiteA" tests="3" failures="1" errors="0" skipped="1">
    <testcase classname="suiteA" name="adds numbers" file="math.test.ts" time="0.01" />
    <testcase classname="suiteA" name="skipped case" file="math.test.ts" time="0.00"><skipped message="pending"/></testcase>
    <testcase classname="suiteA" name="caption preserves &amp; checks" file="caption.test.ts" time="0.02">
      <failure message="expected 1 to equal 2">AssertionError</failure>
    </testcase>
  </testsuite>
</testsuites>
`;
  r.save("junit.xml", junit);
  r.save(
    "emit-junit.cjs",
    "const fs=require('fs');fs.copyFileSync('junit.xml','report.xml');console.log('noise');process.exitCode=1;",
  );
  r.save(
    "../cfg-junit",
    JSON.stringify({
      gates: [
        {
          name: "junit:test",
          cmd: "node emit-junit.cjs",
          category: "test",
          reportFormat: "junit",
          reportPath: "report.xml",
        },
      ],
    }),
  );
  const jRes = r.cli(
    "check",
    "--config",
    "../cfg-junit",
    "--json",
    "--schema",
    "2",
  );
  const jData = JSON.parse(jRes.stdout);
  expect(jData.gates[0]).toMatchObject({
    testsRan: 3,
    testsPassed: 1,
    testsFailed: 1,
    testsSkipped: 1,
    failedTestIds: ["caption preserves & checks"],
  });

  const tap = [
    "TAP version 14",
    "# Subtest: outer group",
    "    # Subtest: ok leaf",
    "    ok 1 - ok leaf",
    "      ---",
    "      duration_ms: 1.2",
    "      ...",
    "    # Subtest: failing leaf",
    "    not ok 2 - failing leaf",
    "      ---",
    "      location: 'spec.mjs:12:3'",
    "      failureType: 'testCodeFailure'",
    "      error: 'expected 2 to equal 3'",
    "      ...",
    "    # Subtest: skipped leaf",
    "    ok 3 - skipped leaf # SKIP later",
    "    1..3",
    "not ok 1 - outer group",
    "  ---",
    "  failureType: 'subtestsFailed'",
    "  ...",
    "1..1",
  ].join("\n");
  r.save(
    "emit-tap.cjs",
    `process.stdout.write(${JSON.stringify(tap + "\n")});process.stderr.write("stderr noise\\n");process.exitCode=1;`,
  );
  r.save(
    "../cfg-tap",
    JSON.stringify({
      gates: [
        {
          name: "tap:test",
          cmd: "node emit-tap.cjs",
          category: "test",
          reportFormat: "tap",
        },
      ],
    }),
  );
  const tRes = r.cli(
    "check",
    "--config",
    "../cfg-tap",
    "--json",
    "--schema",
    "2",
  );
  const tData = JSON.parse(tRes.stdout);
  expect(tData.gates[0]).toMatchObject({
    testsRan: 3,
    testsPassed: 1,
    testsFailed: 1,
    testsSkipped: 1,
    failedTestIds: ["failing leaf"],
  });
}, 30000);

test("V3-R8a: source mutated during gate execution triggers STALE_EVIDENCE", () => {
  const r = repo();
  r.save("src.ts", "export const v = 1;\n");
  r.save(
    "mutate.cjs",
    "const fs=require('fs');fs.writeFileSync('src.ts','export const v = 2;\\n');console.log('# tests 1\\n# pass 1');",
  );
  r.commit();
  r.save("../cfg", JSON.stringify({ testCommand: "node mutate.cjs" }));
  const res = r.cli("check", "--config", "../cfg", "--json", "--schema", "2");
  expect(res.status).toBe(1);
  const data = JSON.parse(res.stdout);
  expect(data.evidenceFresh).toBe(false);
  expect(data.status).toBe("BLOCKED");
  expect(data.findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ rule: "STALE_EVIDENCE", severity: "block" }),
    ]),
  );
}, 30000);

test("V3-R8b: newly added empty test body flagged, helper/throws tests pass", () => {
  const r = repo();
  r.save("sample.test.ts", "export {};\n");
  r.commit();

  // Positive: empty body
  r.save(
    "sample.test.ts",
    "test('placeholder', () => {});\n",
  );
  const emptyRes = r.check("--fast");
  expect(emptyRes.findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ rule: "EMPTY_TEST_BODY", severity: "warn" }),
    ]),
  );

  // Negative: helper call & assert.throws
  r.save(
    "sample.test.ts",
    "test('helper', () => { runCommonChecks(); });\ntest('throws', () => { assert.throws(() => boom()); });\n",
  );
  const okRes = r.check("--fast");
  expect(okRes.status).toBe("PASS");
  expect(okRes.findings).toEqual([]);
}, 30000);

test("V3-R8b (python): empty def test_* flagged, helper test passes", () => {
  const r = repo();
  r.save("test_sample.py", "# initial\n");
  r.commit();

  r.save(
    "test_sample.py",
    "def test_placeholder():\n    pass\n",
  );
  const emptyRes = r.check("--fast");
  expect(emptyRes.findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ rule: "EMPTY_TEST_BODY", severity: "warn" }),
    ]),
  );

  r.save(
    "test_sample.py",
    "def test_helper():\n    run_common_checks()\n",
  );
  const okRes = r.check("--fast");
  expect(okRes.status).toBe("PASS");
  expect(okRes.findings).toEqual([]);
  expect(readFileSync(join(r.cwd, "test_sample.py"), "utf8")).toContain(
    "run_common_checks",
  );
}, 30000);
