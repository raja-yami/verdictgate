import { test, expect } from "vitest";
import { repo } from "./repo";
import { parseTap, parseJunit } from "../src/gate/parsers";
import { checkManifest } from "../src/gate/manifest";
import { computePackageCoverage } from "../src/git/packages";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
test("xml quoted angle", () => {
  expect(
    parseJunit('<testsuite name="a -> b" tests="4" failures="2" />'),
  ).toMatchObject({ testsRan: 4, testsFailed: 2 });
  expect(
    parseJunit(
      '<testsuite><testcase name="handles a > b" file="src/math.test.ts" /></testsuite>',
    )?.executedTestIds[0],
  ).toContain("handles a > b");
});
test("xml stack", () =>
  expect(
    parseJunit(
      '<testsuite tests="2"><testsuite tests="1"/><testsuite><testcase name="b"/></testsuite></testsuite>',
    ),
  ).toMatchObject({ testsRan: 2, suitesDetected: 2 }));
const tap = (s: string) => parseTap("TAP version 13\n" + s + "\n1..2\n");
test("TAP space", () =>
  expect(
    tap("ok 1 # SKIP windows only\nnot ok 2 auth check failed"),
  ).toMatchObject({ testsFailed: 1, testsSkipped: 1 }));
test("TAP separator", () =>
  expect(tap("ok 1 - works\n---\nnot ok 2 - fails")?.testsFailed).toBe(1));
test("TAP streams", () => {
  expect(
    tap("ok 1 - works\n1..1\nTAP version 14\nok 1 - empty.test.js\n# suites 0")
      ?.emptySuite,
  ).toBe(true);
  expect(tap("ok 1 - a\nok 2 - b")?.emptySuite).toBe(false);
});
test("stable location", () => {
  const id = (n: number) =>
    tap("ok 1 - a\n  ---\n  location: src/a.ts:" + n + ":3\n  ...\nok 2 - b")
      ?.executedTestIds[0];
  expect(id(4)).toBe("src/a.ts::a");
  expect(id(8)).toBe(id(4));
});
test("manifest missing", () => {
  const m = {
    schemaVersion: 1 as const,
    generatedAt: "",
    gates: { suite: ["a"] },
  };
  for (const ids of [undefined, [], ["a"]])
    expect(
      checkManifest(
        m,
        [{ name: "suite", exit: 0, durationMs: 2, executedTestIds: ids }],
        true,
      ),
    ).toHaveLength(ids?.length ? 0 : 1);
  expect(checkManifest(m, [], true)[0].severity).toBe("block");
});
test.each(["exit 1", "echo Tests: 1 passed"])("preserve baseline %s", (cmd) => {
  const r = repo();
  r.save(".verdictgate-manifest.json", "original");
  r.save("../cfg", JSON.stringify({ testCommand: cmd }));
  expect(r.cli("manifest", "update", "--config", "../cfg").status).toBe(2);
  expect(readFileSync(join(r.cwd, ".verdictgate-manifest.json"), "utf8")).toBe(
    "original",
  );
});
test("filtered wildcard", () => {
  const r = repo();
  for (const dir of ["src/esm", "apps/web", "tests/fixtures/demo"]) {
    mkdirSync(join(r.cwd, dir), { recursive: true });
    r.save(
      dir + "/package.json",
      dir === "src/esm" ? '{"type":"module"}' : '{"main":"a.js"}',
    );
  }
  const gate = {
    name: "g",
    category: "test" as const,
    packages: ["*"],
    cmd: "x",
    paths: ["src/**"],
  };
  const cfg = { timeoutMs: 1, allowlist: ["tests/fixtures/**"], gates: [gate] };
  const o = computePackageCoverage(
    ["src/esm/a.js", "apps/web/a.js", "tests/fixtures/demo/a.js"],
    r.cwd,
    cfg,
    [{ ...gate, exit: 0, durationMs: 1 }],
    false,
  );
  expect(o.coverage.changedPackages).toEqual(["apps/web", "root"]);
  expect(o.coverage.verifiedPackages).toEqual(["root"]);
  expect(
    computePackageCoverage(
      ["src/a.ts"],
      r.cwd,
      { ...cfg, requiredGates: ["lint", "test"] },
      [{ ...gate, exit: 0, durationMs: 1 }],
      false,
    ).coverage.complete,
  ).toBe(false);
});
test("worktree and base submodules", () => {
  const r = repo();
  r.save("a.ts", "1");
  r.commit();
  r.git(
    "update-index",
    "--add",
    "--cacheinfo",
    "160000," + r.git("rev-parse", "HEAD") + ",lib",
  );
  r.git(
    "-c",
    "user.name=A",
    "-c",
    "user.email=a@b.com",
    "commit",
    "-qm",
    "sub",
  );
  for (const a of [[], ["--base", "HEAD~1"]])
    expect(
      r.check("--schema", "2", "--fast", ...a).coverage.submodulesDetected,
    ).toContain("lib");
}, 30000);
test("oversized text and binary", () => {
  const r = repo();
  r.save("big.json", "a".repeat(1060000));
  r.git("add", ".");
  expect(r.check("--staged", "--fast", "--strict").status).toBe("PASS");
  r.save("big.json", "\0" + "a".repeat(1060000));
  r.git("add", ".");
  expect(r.check("--staged", "--fast", "--strict").status).toBe("BLOCKED");
}, 30000);
test("allowed oversized", () => {
  const r = repo();
  mkdirSync(join(r.cwd, "tests/fixtures"), { recursive: true });
  r.save("tests/fixtures/big.ts", "a".repeat(1060000));
  expect(r.check("--strict", "--fast").status).toBe("PASS");
});
test("rename formatting", () => {
  const r = repo();
  const s = "// comment\n".repeat(30);
  r.save("old.test.ts", s + "expect(x).toBe(2)");
  r.commit();
  r.git("mv", "old.test.ts", "new.test.ts");
  r.save("new.test.ts", s + "  expect(x).toBe(2)");
  r.git("add", ".");
  expect(r.check("--fast").findings).toEqual([]);
});
