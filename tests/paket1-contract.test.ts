import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";
import { repo } from "./repo";

const CLI = resolve("dist/cli.js");

function runRaw(cwd: string, ...args: string[]) {
  const proc = spawnSync(process.execPath, [CLI, "check", ...args], {
    cwd,
    encoding: "buffer",
    env: { ...process.env, NO_COLOR: "1" },
  });
  return {
    status: proc.status,
    stdout: proc.stdout ?? Buffer.alloc(0),
    stderr: (proc.stderr ?? Buffer.alloc(0)).toString("utf8"),
  };
}

const ALLOWED_V1_TOP_KEYS = new Set([
  "schemaVersion",
  "scope",
  "head",
  "strict",
  "incomplete",
  "skipped",
  "report",
  "status",
  "mode",
  "summary",
  "findings",
  "gates",
  "omitted",
  "note",
]);

const ALLOWED_V1_FINDING_KEYS = new Set(["rule", "severity", "line", "file"]);

function assertCompactV1(buf: Buffer) {
  expect(buf.length).toBeGreaterThan(0);
  expect(buf[buf.length - 1]).toBe(0x0a);
  expect(buf.length).toBeLessThanOrEqual(768);
  const parsed = JSON.parse(buf.toString("utf8")) as Record<string, unknown>;
  expect(parsed.schemaVersion).toBe(1);
  for (const key of Object.keys(parsed)) {
    expect(ALLOWED_V1_TOP_KEYS.has(key)).toBe(true);
  }
  const findings = parsed.findings as Record<string, unknown>[];
  expect(Array.isArray(findings)).toBe(true);
  expect(findings.length).toBeLessThanOrEqual(7);
  for (const f of findings) {
    expect("kind" in f).toBe(false);
    for (const key of Object.keys(f)) {
      expect(ALLOWED_V1_FINDING_KEYS.has(key)).toBe(true);
    }
  }
  return parsed;
}

test("compact JSON v1 stays <= 768 B UTF-8 + LF with >7 Unicode findings and no kind key", () => {
  const r = repo();
  mkdirSync(join(r.cwd, "tests"), { recursive: true });
  const files: string[] = [];
  for (let i = 0; i < 10; i++) {
    const name = `tests/pengujian_panjang_unicode_${i}_αβγδεζηθ.test.ts`;
    files.push(name);
    r.save(
      name,
      `test("case ${i}", () => {\n  expect(compute(${i})).toBe(${i});\n});\n`,
    );
  }
  r.commit();
  for (let i = 0; i < 10; i++) {
    r.save(files[i], `test("case ${i}", () => {\n});\n`);
  }
  const res = runRaw(r.cwd, "--fast", "--json");
  expect(res.status).toBe(1);
  const data = assertCompactV1(res.stdout);
  expect(data.status).toBe("BLOCKED");
  expect(Number(data.omitted)).toBeGreaterThan(0);
}, 30000);

test("compact JSON v1 handles clean bootstrap WARN alone and with P0 BLOCKED", () => {
  const r = repo();
  mkdirSync(join(r.cwd, "tests"), { recursive: true });
  r.save("tests/a.test.ts", 'test("a", () => {\n  expect(fn(1)).toBe(2);\n});\n');
  r.commit();
  r.save(".verdictgate.json", "{}\n");

  const warnRes = runRaw(r.cwd, "--fast", "--json");
  expect(warnRes.status).toBe(0);
  const warnData = assertCompactV1(warnRes.stdout);
  expect(warnData.status).toBe("WARN");
  expect(
    (warnData.findings as { rule: string; severity: string }[]).some(
      (f) => f.rule === "VERDICTGATE_TAMPERED" && f.severity === "warn",
    ),
  ).toBe(true);

  r.save("tests/a.test.ts", 'test("a", () => {\n});\n');
  const blockRes = runRaw(r.cwd, "--fast", "--json");
  expect(blockRes.status).toBe(1);
  const blockData = assertCompactV1(blockRes.stdout);
  expect(blockData.status).toBe("BLOCKED");
  expect(
    (blockData.findings as { rule: string; severity: string }[]).some(
      (f) => f.rule === "ASSERTION_REMOVED" && f.severity === "block",
    ),
  ).toBe(true);
}, 30000);

test("bootstrap config with marker command never executes in default offline check", () => {
  const r = repo();
  mkdirSync(join(r.cwd, "tests"), { recursive: true });
  r.save("tests/a.test.ts", 'test("a", () => {\n  expect(1 + 1).toBe(2);\n});\n');
  r.commit();
  const marker = join(r.cwd, "should-not-exist.marker");
  r.save(
    ".verdictgate.json",
    JSON.stringify({
      testCommand: `node -e "require('fs').writeFileSync('should-not-exist.marker','ran')"`,
    }),
  );
  const res = runRaw(r.cwd, "--json");
  expect(res.status).toBe(1);
  assertCompactV1(res.stdout);
  expect(existsSync(marker)).toBe(false);
}, 30000);
