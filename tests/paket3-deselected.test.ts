import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { metrics } from "../src/gate/zero-test-guard";
import { fixture } from "./paket3-fixture";

test.each([
  ["3 passed, 2 deselected", { testsRan: 3, testsPassed: 3, testsDeselected: 2, testsFailed: 0 }],
  ["1 failed, 4 passed, 1 skipped, 3 deselected", { testsRan: 6, testsFailed: 1, testsSkipped: 1, testsDeselected: 3 }],
  ["5 deselected", { testsRan: 0, emptySuite: true, testsDeselected: 5 }],
  ["3 passed", { testsRan: 3, testsPassed: 3, testsDeselected: 0 }],
])("pytest metrics for %s", (output, expected) => {
  expect(metrics(`==== ${output} in 0.12s ====`)).toMatchObject(expected);
});

test("strict deselection is visible in schema v2 and absent from v1", () => {
  const repo = fixture({
    "test.cjs": "console.log('==== 3 passed, 2 deselected in 0.12s ====');\n",
    ".verdictgate.json": JSON.stringify({
      gates: [{ name: "test", category: "test", cmd: "node test.cjs", reportFormat: "text" }],
    }),
  });
  try {
    const v2 = repo.check("--strict", "--schema", "2");
    expect(v2.status).toBe(0);
    expect(JSON.parse(v2.stdout)).toMatchObject({
      status: "PASS",
      summary: { testsDeselected: 2, testsSkipped: 0 },
      gates: [{ testsDeselected: 2, testsRan: 3 }],
    });
    const report = join(repo.root, "audit.json");
    const v1 = repo.check("--strict", "--all-findings", "--report-full", report);
    expect(v1.status).toBe(0);
    expect(v1.stdout).not.toContain("testsDeselected");
    expect(readFileSync(report, "utf8")).not.toContain("testsDeselected");
  } finally {
    repo.close();
  }
});

const deselectionCases = {
  node:   { category: "test", reportFormat: "text", output: "# tests 2\n# pass 2\n# fail 0", testsRan: 2, testsDeselected: 0 },
  pytest: { category: "test", reportFormat: "text", output: "3 passed in 0.12s", testsRan: 3, testsDeselected: 0 },
  subset: { category: "test", reportFormat: "text", output: "3 passed, 2 deselected in 0.12s", testsRan: 3, testsDeselected: 2 },
  tap:    { category: "test", reportFormat: "tap", output: "TAP version 13\nok 1 - example\n1..1", testsRan: 1, testsDeselected: null },
  junit:  { category: "test", reportFormat: "junit", output: '<testsuite tests="1" failures="0"><testcase name="example"/></testsuite>', testsRan: 1, testsDeselected: null },
  lint:   { category: "lint", reportFormat: "text", output: "lint passed", testsRan: null, testsDeselected: null },
};

test.each([
  { scenario: "Node text", names: ["node"], total: 0 },
  { scenario: "pytest text", names: ["pytest"], total: 0 },
  { scenario: "structured and non-test gates", names: ["tap", "junit", "lint"], total: 0 },
  { scenario: "mixed gate counts", names: ["subset", "node", "lint"], total: 2 },
] as const)("M1 reports deselection for $scenario", ({ names, total }) => {
  const files: Record<string, string> = {};
  const gates = names.map((name) => {
    const { category, reportFormat, output } = deselectionCases[name];
    files[name + ".cjs"] = "console.log(" + JSON.stringify(output) + ");\n";
    return { name, category, reportFormat, cmd: "node " + name + ".cjs" };
  });
  const repo = fixture({ ...files, ".verdictgate.json": JSON.stringify({ gates }) });
  try {
    const result = repo.check("--strict", "--schema", "2");
    expect(result.status).toBe(0);
    const report = JSON.parse(result.stdout);
    expect(report).toMatchObject({
      status: "PASS",
      summary: { testsDeselected: total },
      gates: names.map((name) => {
        const { testsRan, testsDeselected } = deselectionCases[name];
        return { name, testsRan, testsDeselected };
      }),
    });
  } finally {
    repo.close();
  }
});
