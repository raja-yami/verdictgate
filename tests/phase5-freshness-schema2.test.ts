import { test, expect } from "vitest";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { repo } from "./repo";
import { run } from "../src/gate/runner";
import { detectSubmodules } from "../src/git/scope";
import { json } from "../src/reporter/json-reporter";
import { receipt } from "../src/reporter/receipt";

function put(r: ReturnType<typeof repo>, file: string, body: string) {
  const full = join(r.cwd, file);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, body);
}

test("ephemeral caches and configured reportPath do not trigger STALE_EVIDENCE", () => {
  const r = repo();
  put(
    r,
    "run.cjs",
    "const fs=require('fs');fs.mkdirSync('__pycache__',{recursive:true});fs.writeFileSync('__pycache__/m.cpython-312.pyc','x');fs.writeFileSync('out.xml','<testsuite name=\"s\" tests=\"1\" failures=\"0\"><testcase name=\"ok\"/></testsuite>');",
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
    }),
  );
  r.commit();
  const res = r.cli("check", "--json", "--schema", "2");
  expect(res.status).toBe(0);
  const data = JSON.parse(res.stdout);
  expect(data.evidenceFresh).toBe(true);
  expect(data.status).toBe("PASS");
}, 30000);

test("timeout cleans up grandchild process tree before delayed write", async () => {
  const r = repo();
  const marker = join(r.cwd, "orphan-wrote.txt");
  put(
    r,
    "child.cjs",
    `setTimeout(() => require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'bad'), 800);\n`,
  );
  put(
    r,
    "parent.cjs",
    `const { spawn } = require('node:child_process');
spawn(process.execPath, [${JSON.stringify(join(r.cwd, "child.cjs"))}], { stdio: 'ignore' });
setInterval(() => {}, 1000);
`,
  );
  const res = await run("test", "node parent.cjs", 200, true, false, "test", undefined, {
    cwd: r.cwd,
  });
  expect(res.error).toBe("TIMEOUT");
  await new Promise((ok) => setTimeout(ok, 1100));
  expect(existsSync(marker)).toBe(false);
}, 30000);

test("detectSubmodules parses 160000 gitlink entries cleanly", () => {
  const entries =
    "100644 abcdef1234567890 0\tsrc/index.ts\0" +
    "160000 1122334455667788 0\tvendor/sub\0";
  expect(detectSubmodules(entries)).toEqual(["vendor/sub"]);
});

test("v1 JSON stays <= 768 UTF-8 bytes with 24+ Unicode findings and new optional indicators", () => {
  const findings = Array.from({ length: 24 }, (_, i) => ({
    file: `packages/🚀-unicode-path-${i}/sub/${"界".repeat(20)}.ts`,
    line: i + 1,
    rule: "TEST_SKIPPED" as const,
    severity: "block" as const,
  }));
  const rec = receipt("full", findings, [], true, "界".repeat(80), 0);
  rec.strict = true;
  rec.incomplete = true;
  rec.skipped = 3;
  rec.report = "audit-full.json";
  const out = json(rec) + "\n";
  expect(Buffer.byteLength(out, "utf8")).toBeLessThanOrEqual(768);
  const parsed = JSON.parse(out);
  expect(parsed.schemaVersion).toBe(1);
  expect(parsed.strict).toBe(true);
  expect(parsed.incomplete).toBe(true);
  expect(parsed.skipped).toBe(3);
  expect(parsed.findings[0].severity).toBe("block");
});

test("single-run --json --schema 2 --report-full keeps identical diffSha256 and rejects --schema 3", () => {
  const r = repo();
  put(r, "a.ts", "export const a = 1;\n");
  r.commit();
  put(r, "a.ts", "export const a = 2;\n// TODO\n");

  const bad = r.cli("check", "--fast", "--json", "--schema", "3");
  expect(bad.status).toBe(2);

  const out = r.cli(
    "check",
    "--fast",
    "--strict",
    "--json",
    "--schema",
    "2",
    "--report-full",
    "../v2-report.json",
  );
  expect(out.status).toBe(1);
  const stdoutData = JSON.parse(out.stdout);
  const fileData = JSON.parse(
    readFileSync(join(r.root, "v2-report.json"), "utf8"),
  );
  expect(stdoutData.schemaVersion).toBe(2);
  expect(fileData.schemaVersion).toBe(2);
  expect(stdoutData.diffSha256).toMatch(/^[a-f0-9]{64}$/);
  expect(stdoutData.diffSha256).toBe(fileData.diffSha256);
  expect(stdoutData.findings[0]).toMatchObject({
    rule: "TODO_ADDED",
    severity: "block",
    originalSeverity: "warn",
    origin: "new",
  });
}, 30000);
