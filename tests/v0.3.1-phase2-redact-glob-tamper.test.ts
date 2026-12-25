import { test, expect } from "vitest";
import { repo } from "./repo";
import { matchGlob } from "../src/scanner/glob";
import { redact } from "../src/reporter/redact";
import { receipt } from "../src/reporter/receipt";
import {
  noopChanges,
  verdictConfigWeakened,
} from "../src/scanner/rules/anti-tamper";
import { parseJunit } from "../src/gate/parsers";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
test("redact", () => {
  const url = "https://github.com/org/repo";
  expect(redact(url)).toBe(url);
  for (const s of [
    "https://u:pass@site/path",
    "ghs_abcd",
    "ASIA1234567890123456",
    "/Users/alice/src",
    "/home/runner/x",
    "C:\\Users\\name;",
  ])
    expect(redact(s)).not.toBe(s);
});
test("ids", () =>
  expect(
    parseJunit(
      '<testsuite><testcase name="works" file="/home/alice/a.ts"/></testsuite>',
    )?.executedTestIds.join(),
  ).not.toContain("alice"));
test("v2 error", () =>
  expect(
    repo().check("--schema", "2", "--strict", "--base", "nonexistent_ref"),
  ).toMatchObject({ schemaVersion: 2, exitCode: 2, strict: true }));
test("dedup", () => {
  const r = repo();
  r.save("a.test.ts", "test('a',()=>{})");
  r.git("add", ".");
  r.save("a.test.ts", "test('aa',()=>{})");
  expect(r.check("--fast", "--strict").summary.blockers).toBe(1);
  expect(
    receipt(
      "fast",
      [1, 1, 2].map((line) => ({
        line,
        rule: "TEST_SKIPPED",
        severity: "block",
        file: "t",
      })),
      [],
      false,
    ).summary.blockers,
  ).toBe(2);
});
test("glob segment", () => {
  for (const s of ["fixtures/a.ts", "src/fixtures/a.ts"])
    expect(matchGlob("**/fixtures/**", s)).toBe(true);
  expect(matchGlob("**/fixtures/**", "src/auth_fixtures/a.ts")).toBe(false);
  expect(matchGlob("**/foo.ts", "evil_foo.ts")).toBe(false);
});
test("scripts", () => {
  for (const k of ["typecheck", "lint", "check"])
    expect(
      noopChanges(JSON.stringify({ scripts: { [k]: "real" } }), "{}"),
    ).toContain(k);
});
test.each([
  ["rules", { TEST_SKIPPED: "block" }, { TEST_SKIPPED: "warn" }],
  ["hygiene", { maxBinaryBytes: 10 }, { maxBinaryBytes: 0 }],
  ["manifest", { enforce: true }, { enforce: false }],
  ["gates", undefined, [{ category: "lint", cmd: "eslint" }]],
] as const)("weaken %s", (k, b, a) => {
  const cfg = (v: unknown) => JSON.stringify({ [k]: v });
  expect(verdictConfigWeakened(cfg(b), cfg(b))).toEqual([]);
  expect(verdictConfigWeakened(cfg(b), cfg(a))).toContain(k);
});
test.each(["src/coverage/a.ts", "tsconfig.tsbuildinfo", ".eslintcache"])(
  "freshness %s",
  (path) => {
    const r = repo();
    mkdirSync(join(r.cwd, "src/coverage"), { recursive: true });
    r.save(
      "run.cjs",
      "require('fs').writeFileSync('" +
        path +
        "','x');process.stdout.write('Tests: 1 passed')",
    );
    r.save("../cfg", '{"testCommand":"node run.cjs"}');
    expect(
      r
        .check("--config", "../cfg", "--all-findings")
        .findings.some((f: { rule: string }) => f.rule === "STALE_EVIDENCE"),
    ).toBe(path.startsWith("src"));
  },
  30000,
);
test("manifest and clipped failure", () => {
  const r = repo();
  r.save(
    "../cfg",
    JSON.stringify({
      gates: [
        {
          name: "g",
          category: "test",
          cmd: "node a.cjs",
          reportFormat: "junit",
        },
      ],
    }),
  );
  for (const fail of [false, true]) {
    const xml =
      '<testsuite><testcase file="/Users/alice/x" name="' +
      "x".repeat(111) +
      ' AKIA1234567890123456">' +
      (fail ? "<failure/>" : "") +
      "</testcase></testsuite>";
    r.save(
      "a.cjs",
      "process.stdout.write(" +
        JSON.stringify(xml) +
        ");process.exitCode=" +
        Number(fail),
    );
    if (!fail) {
      expect(r.cli("manifest", "update", "--config", "../cfg").status).toBe(0);
      expect(
        readFileSync(join(r.cwd, ".verdictgate-manifest.json"), "utf8"),
      ).not.toMatch(/alice|AKIA/);
    } else
      expect(
        r.check("--config", "../cfg", "--all-findings").gates[0].error,
      ).not.toMatch(/AKIA/);
  }
}, 30000);
