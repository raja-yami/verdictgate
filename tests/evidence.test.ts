import { test, expect } from "vitest";
import { repo } from "./repo";
import { metrics } from "../src/gate/zero-test-guard";
import { distill, failureIds } from "../src/reporter/distiller";
import { detect } from "../src/gate/stack-detector";
test.each([
  "Tests  2 passed (2)",
  "Tests: 2 passed, 2 total",
  "2 passing (1ms)",
  "# tests 2\n# pass 2",
  "2 passed in 0.12s",
  "Ran 2 tests in 0s\nOK",
])("stats %s", (s) => {
  expect(metrics(s)).toMatchObject({ testsRan: 2, testsPassed: 2 });
});
test("native unittest", () => {
  const r = repo();
  r.save(
    "test_one.py",
    "import unittest\nclass T(unittest.TestCase):\n    def test_ok(self): self.assertEqual(2+2,4)\n",
  );
  expect(r.check()).toMatchObject({
    exit: 0,
    gates: [{ name: "unittest", testsRan: 1, testsPassed: 1 }],
  });
  r.save("test_one.py", "import unittest\n");
  expect(r.check()).toMatchObject({
    exit: 1,
    gates: [{ error: "ZERO_TESTS" }],
  });
  r.save("test_one.py", "import pytest\nimport unittest\n");
  const prior = process.cwd();
  try {
    process.chdir(r.cwd);
    expect(detect()).toEqual([{ name: "pytest", category:"test", cmd: "pytest -q" }]);
  } finally {
    process.chdir(prior);
  }
}, 30000);
test.each(["exit 0", "echo ok"])(
  "unverified %s",
  (cmd) => {
    const r = repo();
    r.save("../config", JSON.stringify({ testCommand: cmd }));
    expect(r.check("--config", "../config")).toMatchObject({
      exit: 1,
      gates: [{ error: "UNVERIFIED_TEST_OUTPUT" }],
    });
  },
  30000,
);
test.each(["skipped", "expected failures"])(
  "strict %s",
  (key) => {
    const r = repo();
    r.save(
      "runner.cjs",
      "process.stdout.write(" +
        JSON.stringify("Ran 2 tests in 0.1s\nOK (" + key + "=1)") +
        ")",
    );
    r.save("../cfg", JSON.stringify({ testCommand: "node runner.cjs" }));
    const args = ["--config", "../cfg"];
    expect(r.check(...args)).toMatchObject({
      exit: 0,
      gates: [
        {
          testsPassed: 1,
          [key === "skipped" ? "testsSkipped" : "expectedFailures"]: 1,
        },
      ],
    });
    expect(r.check(...args, "--strict")).toMatchObject({
      exit: 1,
      gates: [{ error: "SKIPPED_OR_EXPECTED_FAILURES" }],
    });
  },
  30000,
);
test("failure IDs survive verbose unittest", () => {
  const r = repo();
  const log =
    "test_good ... ok\n".repeat(500) +
    "FAIL: test_first (T)\nAssertionError\nFAIL: test_second (T)\nERROR: test_error (T)\nRan 503 tests in 1s\nFAILED (failures=2, errors=1)";
  expect(metrics(log)?.testsFailed).toBe(3);
  expect(failureIds(log).errorTestIds).toEqual(["test_error"]);
  expect(distill(log)).toContain("test_first, test_second");
  r.save(
    "runner.cjs",
    "process.stderr.write(" + JSON.stringify(log) + ");process.exitCode=1",
  );
  r.save("../cfg", JSON.stringify({ testCommand: "node runner.cjs" }));
  const args = ["--config", "../cfg"];
  expect(r.check(...args)).toMatchObject({
    exit: 1,
    gates: [
      {
        failedTestIds: ["test_first", "test_second"],
        error: expect.stringContaining("test_first, test_second"),
      },
    ],
  });
  expect(r.cli("check", ...args).stdout).toContain("test_first, test_second");
}, 30000);
