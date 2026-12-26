import { test, expect } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { repo } from "./repo";

function put(r: ReturnType<typeof repo>, file: string, body: string) {
  const full = join(r.cwd, file);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, body);
}

function setupMonorepo(manifestScope?: "global" | "selected") {
  const r = repo();
  put(
    r,
    "packages/a/run.cjs",
    `const fs = require('fs');
const count = Number(process.env.A_COUNT || 2);
let cases = '<testcase name="a1" file="a.test.ts"/>';
if (count >= 2) cases += '<testcase name="a2" file="a.test.ts"/>';
fs.writeFileSync('out-a.xml', '<testsuite name="a" tests="' + count + '" failures="0">' + cases + '</testsuite>');
`,
  );
  put(
    r,
    "packages/b/run.cjs",
    `const fs = require('fs');
fs.writeFileSync('out-b.xml', '<testsuite name="b" tests="2" failures="0"><testcase name="b1" file="b.test.ts"/><testcase name="b2" file="b.test.ts"/></testsuite>');
`,
  );
  put(r, "packages/a/src.ts", "export const a = 1;\n");
  put(r, "packages/b/src.ts", "export const b = 1;\n");
  const gates = [
    {
      name: "a:test",
      cwd: "packages/a",
      cmd: "node run.cjs",
      category: "test",
      packages: ["packages/a"],
      paths: ["packages/a/**"],
      reportFormat: "junit",
      reportPath: "out-a.xml",
    },
    {
      name: "b:test",
      cwd: "packages/b",
      cmd: "node run.cjs",
      category: "test",
      packages: ["packages/b"],
      paths: ["packages/b/**"],
      reportFormat: "junit",
      reportPath: "out-b.xml",
    },
  ];
  put(
    r,
    ".verdictgate.json",
    JSON.stringify({
      gates,
      manifest: {
        enforce: true,
        ...(manifestScope ? { scope: manifestScope } : {}),
      },
    }),
  );
  r.commit();
  const upd = r.cli("manifest", "update");
  expect(upd.status).toBe(0);
  r.git("add", ".verdictgate-manifest.json");
  r.commit();
  return { r, gates };
}

test("F03: default global scope remains compatible and flags unselected gate b", () => {
  const { r } = setupMonorepo();
  put(r, "packages/a/src.ts", "export const a = 2;\n");

  const res = r.cli("check", "--strict", "--json", "--schema", "2");
  expect(res.status).toBe(1);
  const data = JSON.parse(res.stdout);
  expect(data.status).toBe("BLOCKED");
  expect(data.coverage.complete).toBe(true);
  expect(data.findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        rule: "MISSING_BASELINE_TESTS",
        severity: "block",
        message: expect.stringContaining("b:test"),
      }),
    ]),
  );
}, 30000);

test("F03: selected scope allows unselected gate b and records exclusion reason", () => {
  const { r } = setupMonorepo("selected");
  put(r, "packages/a/src.ts", "export const a = 2;\n");

  const res = r.cli("check", "--strict", "--json", "--schema", "2");
  expect(res.status).toBe(0);
  const data = JSON.parse(res.stdout);
  expect(data.status).toBe("PASS");
  expect(data.coverage.complete).toBe(true);
  expect(data.findings).toEqual([]);
  expect(data.gates.map((g: { name: string }) => g.name)).toEqual(["a:test"]);
  expect(data.coverage.skipped).toEqual(
    expect.arrayContaining([
      expect.stringMatching(/manifest-gate:b:test.*packages\/b\/\*\*/),
    ]),
  );
  expect(data.note).toContain("b:test");
}, 30000);

test("F03: selected scope still detects baseline gate removed from config", () => {
  const { r, gates } = setupMonorepo("selected");
  put(r, "packages/a/src.ts", "export const a = 2;\n");
  put(
    r,
    "../removed-b.json",
    JSON.stringify({
      gates: [gates[0]],
      manifest: { enforce: true, scope: "selected" },
    }),
  );

  const res = r.cli(
    "check",
    "--config",
    "../removed-b.json",
    "--strict",
    "--json",
    "--schema",
    "2",
  );
  expect(res.status).toBe(1);
  const data = JSON.parse(res.stdout);
  expect(data.status).toBe("BLOCKED");
  expect(data.findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        rule: "MISSING_BASELINE_TESTS",
        severity: "block",
        message: expect.stringContaining("b:test"),
      }),
    ]),
  );
}, 30000);

test("F03: selected scope still flags missing test ID in active gate a", () => {
  const { r, gates } = setupMonorepo("selected");
  put(r, "packages/a/src.ts", "export const a = 2;\n");
  put(
    r,
    "../drop-a-test.json",
    JSON.stringify({
      gates: [
        {
          ...gates[0],
          cmd: "node -e \"process.env.A_COUNT=1;require('./run.cjs')\"",
        },
        gates[1],
      ],
      manifest: { enforce: true, scope: "selected" },
    }),
  );

  const res = r.cli(
    "check",
    "--config",
    "../drop-a-test.json",
    "--strict",
    "--json",
    "--schema",
    "2",
  );
  expect(res.status).toBe(1);
  const data = JSON.parse(res.stdout);
  expect(data.status).toBe("BLOCKED");
  expect(data.findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        rule: "MISSING_BASELINE_TESTS",
        severity: "block",
        message: expect.stringContaining("a:test"),
      }),
    ]),
  );
}, 30000);
