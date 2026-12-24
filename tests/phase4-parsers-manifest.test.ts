import { test, expect } from "vitest";
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { repo } from "./repo";
import { parseJunit } from "../src/gate/parsers/junit";
import { parseTap } from "../src/gate/parsers/tap";
import { extractFailures } from "../src/gate/parsers/text";

function put(r: ReturnType<typeof repo>, file: string, body: string) {
  const full = join(r.cwd, file);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, body);
}

test("extractFailures skips headers and preserves full names, Unicode, duplicates, and module load errors", () => {
  const nodeSpec = [
    "✖ caption preserves word boundaries (1.23ms)",
    "✖ failing tests:",
    "test at boundary.test.mjs:3:1",
    "✖ caption preserves word boundaries (1.23ms)",
    "  AssertionError [ERR_ASSERTION]: Expected 1 to equal 2",
  ].join("\n");
  const out = extractFailures(nodeSpec);
  expect(out.failedTestIds).toEqual(["caption preserves word boundaries"]);
  expect(out.failedTestDetails[0]).toMatchObject({
    name: "caption preserves word boundaries",
    file: "boundary.test.mjs",
    line: 3,
  });
  expect(out.failureIdConfidence).toBe("high");

  const dupSpec = [
    "✖ failing tests:",
    "test at a.test.mjs:2:1",
    "✖ shared case (1ms)",
    "test at b.test.mjs:2:1",
    "✖ shared case (1ms)",
  ].join("\n");
  const dupOut = extractFailures(dupSpec);
  expect(dupOut.failedTestIds).toEqual([
    "a.test.mjs::shared case",
    "b.test.mjs::shared case",
  ]);
  expect(dupOut.failureIdConfidence).toBe("high");

  const modErr = extractFailures(
    "Error [ERR_MODULE_NOT_FOUND]: Cannot find module './missing.mjs'\n",
  );
  expect(modErr.errorTestIds).toEqual(["module_load_error"]);
  expect(modErr.failedTestIds).not.toContain("failing");
});

test("parseJunit handles nested suites, entities, CDATA, skipped, failure, error", () => {
  const xml = `<?xml version="1.0"?>
<testsuites>
  <testsuite name="alpha" tests="4" failures="1" errors="1" skipped="1">
    <testcase classname="alpha" name="ok &amp; fast" file="a.test.ts" />
    <testcase classname="alpha" name="skip me" file="a.test.ts"><skipped message="todo"/></testcase>
    <testcase classname="alpha" name="boom fail" file="a.test.ts"><failure><![CDATA[bad value]]></failure></testcase>
    <testcase classname="alpha" name="boom err" file="a.test.ts"><error message="crash"/></testcase>
  </testsuite>
</testsuites>`;
  const res = parseJunit(xml);
  expect(res).toMatchObject({
    suitesDetected: 1,
    testsRan: 4,
    testsPassed: 1,
    testsFailed: 2,
    testsSkipped: 1,
    failedTestIds: ["boom fail"],
    errorTestIds: ["boom err"],
    failureIdConfidence: "high",
    metricStatus: "complete",
  });
  expect(res?.failedTestDetails.find((d) => d.name === "boom fail")?.reason).toBe(
    "bad value",
  );
});

test("parseTap handles TAP v14 nested subtests, SKIP/TODO, YAMLish, and ignores interleaved noise", () => {
  const tap = [
    "random stdout noise",
    "TAP version 14",
    "# Subtest: outer",
    "    # Subtest: first pass",
    "    ok 1 - first pass",
    "    # Subtest: second fail",
    "    not ok 2 - second fail",
    "      ---",
    "      location: 'tests/x.mjs:10:2'",
    "      error: 'expected true'",
    "      ...",
    "    # Subtest: third skip",
    "    ok 3 - third skip # SKIP env",
    "    1..3",
    "not ok 1 - outer",
    "  ---",
    "  failureType: 'subtestsFailed'",
    "  ...",
    "1..1",
    "trailing noise",
  ].join("\n");
  const res = parseTap(tap);
  expect(res).toMatchObject({
    testsRan: 3,
    testsPassed: 1,
    testsFailed: 1,
    testsSkipped: 1,
    failedTestIds: ["second fail"],
    metricStatus: "complete",
  });
  expect(res?.failedTestDetails[0]).toMatchObject({
    file: "tests/x.mjs",
    line: 10,
    reason: "expected true",
  });
});

test("parseTap catches Node 20 empty file (# suites 0) and chained # tests 0", () => {
  const emptyNode20 = [
    "TAP version 13",
    "# Subtest: x.test.cjs",
    "ok 1 - x.test.cjs",
    "  ---",
    "  duration_ms: 42.1",
    "  ...",
    "1..1",
    "# tests 1",
    "# suites 0",
    "# pass 1",
  ].join("\n");
  expect(parseTap(emptyNode20)).toMatchObject({
    testsRan: 0,
    testsPassed: 0,
    emptySuite: true,
  });

  const chainedEmpty = [
    "TAP version 13",
    "# Subtest: first",
    "ok 1 - first",
    "# Subtest: second",
    "ok 2 - second",
    "1..2",
    "# tests 2",
    "# pass 2",
    "# tests 0",
    "# pass 0",
  ].join("\n");
  expect(parseTap(chainedEmpty)).toMatchObject({
    emptySuite: true,
  });
});

test("anti-stale reportPath guard blocks when report file was not freshly written", () => {
  const r = repo();
  const staleXml =
    '<testsuite name="s" tests="1" failures="0"><testcase name="old"/></testsuite>';
  put(r, "old-report.xml", staleXml);
  const oldTime = new Date(Date.now() - 60000);
  utimesSync(join(r.cwd, "old-report.xml"), oldTime, oldTime);
  put(r, "noop.cjs", "console.log('did not write report');\n");
  put(
    r,
    "../cfg-stale.json",
    JSON.stringify({
      gates: [
        {
          name: "junit:stale",
          cmd: "node noop.cjs",
          category: "test",
          reportFormat: "junit",
          reportPath: "old-report.xml",
        },
      ],
    }),
  );
  const res = r.check("--config", "../cfg-stale.json");
  expect(res.status).toBe("BLOCKED");
  expect(res.gates[0].error).toBe("STALE_REPORT_FILE");
}, 30000);

test("manifest update and check detect silently missing baseline tests", () => {
  const r = repo();
  put(
    r,
    "run.cjs",
    `const fs=require('fs');const count=Number(process.env.N||2);let cases='<testcase name="alpha" file="a.test.ts"/>';if(count>=2)cases+='<testcase name="beta" file="a.test.ts"/>';fs.writeFileSync('out.xml','<testsuite name="s" tests="'+count+'" failures="0">'+cases+'</testsuite>');`,
  );
  put(
    r,
    ".verdictgate.json",
    JSON.stringify({
      gates: [
        {
          name: "unit",
          cmd: "node run.cjs",
          category: "test",
          reportFormat: "junit",
          reportPath: "out.xml",
          packages: ["*"],
        },
      ],
      manifest: { enforce: true },
    }),
  );
  r.commit();

  const upd = r.cli("manifest", "update");
  expect(upd.status).toBe(0);
  const manifest = JSON.parse(
    readFileSync(join(r.cwd, ".verdictgate-manifest.json"), "utf8"),
  );
  expect(manifest.gates.unit).toEqual([
    "a.test.ts::alpha",
    "a.test.ts::beta",
  ]);

  // Now drop one test silently by editing runner via external config so .verdictgate.json isn't dirty
  put(
    r,
    "../drop.json",
    JSON.stringify({
      gates: [
        {
          name: "unit",
          cmd: 'node -e "process.env.N=1;require(\'./run.cjs\')"',
          category: "test",
          reportFormat: "junit",
          reportPath: "out.xml",
          packages: ["*"],
        },
      ],
      manifest: { enforce: true },
    }),
  );
  const chk = r.check("--config", "../drop.json", "--all-findings");
  expect(chk.status).toBe("BLOCKED");
  expect(chk.findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        rule: "MISSING_BASELINE_TESTS",
        severity: "block",
      }),
    ]),
  );
}, 30000);
