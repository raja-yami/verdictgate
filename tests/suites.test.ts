import { test, expect } from "vitest";
import { repo } from "./repo";
import { metrics } from "../src/gate/zero-test-guard";
test("all supported summaries", () => {
  const text = [
    "Ran 3 tests in 0s",
    "OK (skipped=1, expected failures=1)",
    "# tests 2",
    "# pass 1",
    "# fail 1",
    "2 passed, 1 xfailed in 0.01s",
    "Tests  1 passed (1)",
    "Tests: 1 passed, 1 total",
    "1 passing (3ms)",
    "1 pending",
  ].join("\n");
  expect(metrics(text)).toMatchObject({
    testsRan: 12,
    testsPassed: 7,
    testsFailed: 1,
    testsSkipped: 2,
    expectedFailures: 2,
    suitesDetected: 6,
    metricStatus: "complete",
  });
  expect(
    metrics("Tests: 1 passed\nRan 1 test in 0s\nFAILED (errors=1)")
      ?.testsFailed,
  ).toBe(1);
  expect(metrics("# tests 2\n# pass 2\n# fail 1")?.testsFailed).toBe(1);
});
test("empty Node file vs real test, including diff", () => {
  const r = repo();
  r.save("../cfg", JSON.stringify({ testCommand: "node --test x.test.cjs" }));
  const args = ["--config", "../cfg"];
  r.save("x.test.cjs", "require('node:test')('real',()=>{})");
  r.commit();
  expect(r.check(...args).status).toBe("PASS");
  r.save("x.test.cjs", "// removed all tests");
  expect(r.check(...args)).toMatchObject({
    status: "BLOCKED",
    gates: [{ error: "ZERO_TESTS" }],
  });
  r.save("x.test.cjs", "const test=require('node:test');test('one',()=>{})");
  r.commit();
  r.save("x.test.cjs", "");
  expect(r.check("--fast").findings[0].rule).toBe("ASSERTION_REMOVED");
  expect(
    metrics("ok 1 - test/empty.test.js\n# tests 1\n# suites 0\n# pass 1")
      ?.emptySuite,
  ).toBe(true);
}, 30000);
test("200KB log retains early failure and middle summary", () => {
  const r = repo();
  r.save("../cfg", JSON.stringify({ testCommand: "node ../output.cjs" }));
  const args = ["--config", "../cfg"];
  r.save(
    "../output.cjs",
    "console.log('AssertionError: ZZZ_ROOT');console.log('x'.repeat(200000));process.exitCode=1",
  );
  expect(r.check(...args).gates[0].error).toContain("ZZZ_ROOT");
  for (const n of [0, 100000]) {
    r.save(
      "../output.cjs",
      "console.log('a'.repeat(" +
        n +
        "));console.log('Tests: 2 passed, 2 total');console.log('x'.repeat(200000))",
    );
    expect(r.check(...args)).toMatchObject({
      status: "PASS",
      gates: [{ testsRan: 2 }],
    });
  }
}, 30000);
