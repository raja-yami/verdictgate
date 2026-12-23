import { test, expect } from "vitest";
import { repo } from "./repo";
import { mkdirSync, readFileSync, chmodSync } from "node:fs";
import { join, delimiter } from "node:path";
import { homedir } from "node:os";
const py = (expected = 4) =>
  "import unittest\nclass T(unittest.TestCase):\n    def test_add(self): self.assertEqual(2+2," +
  expected +
  ")\n";
function history() {
  const r = repo();
  r.save(
    ".verdictgate.json",
    JSON.stringify({ testCommand: "node --test x.test.cjs" }),
  );
  r.save(
    "x.test.cjs",
    "require('node:test')('sum',()=>require('node:assert').equal(2+2,4))",
  );
  r.commit();
  r.save(
    "x.test.cjs",
    "require('node:test')('sum',()=>require('node:assert').equal(2+2,5))",
  );
  r.commit();
  return r;
}
const base = ["--base", "HEAD~1", "--strict"];
test("R1 dirty source", () => {
  const r = history();
  r.git("restore", "--source=HEAD~1", "x.test.cjs");
  expect(r.check(...base)).toMatchObject({ status: "ERROR", exit: 2 });
}, 30000);
test("R2 dirty config", () => {
  const r = history();
  r.save(
    ".verdictgate.json",
    JSON.stringify({ testCommand: "echo Tests: 1 passed" }),
  );
  expect([1, 2]).toContain(r.check(...base).exit);
}, 30000);
test("R3 mixed Python", () => {
  const r = repo();
  r.save("test_root.py", py());
  mkdirSync(join(r.cwd, "tests"));
  r.save("tests/test_sub.py", py(5));
  const out = r.check("--all-findings");
  expect(
    out.gates.reduce(
      (sum: number, g: { testsRan: number }) => sum + g.testsRan,
      0,
    ),
  ).toBe(2);
  expect(out.status).toBe("BLOCKED");
}, 30000);
test("R4a remove test script", () => {
  const r = repo();
  r.save("package.json", '{\n"scripts":{\n"test":"vitest run"\n}\n}');
  r.commit();
  r.save("package.json", '{\n"scripts":{\n}\n}');
  expect(r.check().findings).toContainEqual(
    expect.objectContaining({ rule: "CONFIG_WEAKENED" }),
  );
});
test("R4b no runner", () => {
  const r = repo();
  expect(r.check("--strict")).toMatchObject({
    status: "BLOCKED",
    findings: [{ rule: "NO_TEST_GATE" }],
  });
  expect(r.check().status).toBe("WARN");
});
test.each(["pass", "fail", "empty", "nonzero"])(
  "R5 %s",
  (kind) => {
    const r = repo();
    r.save(
      "a.cjs",
      "const t=require('node:test');t('first',()=>{});t('second',()=>{});",
    );
    r.save(
      "b.cjs",
      kind === "empty"
        ? "console.log('# tests 0\\n# pass 0')"
        : "require('node:test')('third',()=>require('node:assert').equal(1," +
            (kind === "pass" ? 1 : 2) +
            "))",
    );
    const cmd =
      "node --test a.cjs && node " +
      (kind === "empty" ? "" : "--test ") +
      "b.cjs" +
      (kind === "fail" ? " || exit 0" : "");
    r.save("../cfg", JSON.stringify({ testCommand: cmd }));
    const o = r.check("--config", "../cfg", "--all-findings");
    if (kind === "pass") expect(o.gates[0].testsRan).toBe(3);
    else {
      expect(o.status).toBe("BLOCKED");
      if (kind === "empty") expect(o.gates[0].error).toBe("ZERO_TESTS");
      else expect(o.gates[0].testsFailed).toBeGreaterThan(0);
    }
  },
  30000,
);
test("R6 Python categories", () => {
  const r = repo();
  r.save("test_x.py", py());
  r.save("mypy.ini", "");
  r.save("ruff.toml", "");
  for (const tool of ["mypy", "ruff"]) {
    const f = tool + (process.platform === "win32" ? ".cmd" : "");
    r.save(
      f,
      process.platform === "win32" ? "@exit /b 0\n" : "#!/bin/sh\nexit 0\n",
    );
    chmodSync(join(r.cwd, f), 0o755);
  }
  const prior = process.env.PATH;
  try {
    process.env.PATH = r.cwd + delimiter + prior;
    expect(r.check("--report-full", "../audit").status).toBe("PASS");
    expect(
      JSON.parse(readFileSync(join(r.root, "audit"), "utf8")).coverage
        .notEvaluated,
    ).toEqual([]);
  } finally {
    process.env.PATH = prior;
  }
}, 30000);
test("R7 normal identifiers", () => {
  const r = repo();
  r.save(
    "birds.ts",
    'const mockingbirdCount=3;\nconst mockup={};\nconst mockery="x";',
  );
  expect(r.check("--fast")).toMatchObject({ status: "PASS", findings: [] });
});
test("R8 report redaction", () => {
  const r = repo();
  const sensitive =
    "Bearer sk-live-12345 password=supersecret --token=abc123 " + homedir();
  r.save(
    "err.cjs",
    "console.error(" + JSON.stringify(sensitive) + ");process.exitCode=1",
  );
  r.save(
    "../cfg",
    JSON.stringify({ testCommand: 'node err.cjs "' + sensitive + '"' }),
  );
  const out = r.check("--config", "../cfg", "--report-full", "../audit");
  expect(out.status).toBe("BLOCKED");
  for (const text of [
    readFileSync(join(r.root, "audit"), "utf8"),
    JSON.stringify(out),
    r.cli("check", "--config", "../cfg").stdout,
    r.cli("check", "--config", "../cfg", "--json", "--all-findings").stdout,
  ]) {
    expect(text).toContain("[REDACTED]");
    for (const s of [
      "sk-live-12345",
      "supersecret",
      "abc123",
      JSON.stringify(homedir()).slice(1, -1),
    ])
      expect(text).not.toContain(s);
  }
}, 30000);
test("P1 scope and flags", () => {
  const r = history();
  expect(r.check("--fast", "--no-exec").exit).toBe(2);
  expect(r.check("--fast", "--fast").exit).toBe(2);
  expect(r.check(...base, "--report-full", "../full").status).toBe("BLOCKED");
  expect(JSON.parse(readFileSync(join(r.root, "full"), "utf8"))).toMatchObject({
    workingTreeClean: true,
    executionSource: "head-verified-worktree",
  });
  r.save("note", "draft");
  expect(r.check(...base).exit).toBe(2);
  r.git("add", "note");
  expect(r.check(...base).exit).toBe(2);
  r.save(".verdictgate.json", "{}");
  for (const flag of ["--fast", "--no-exec", "--staged"])
    expect(r.check(flag, ...(flag === "--staged" ? [] : base))).toMatchObject({
      status: "BLOCKED",
      findings: [{ rule: "VERDICTGATE_TAMPERED" }],
      gates: [],
    });
}, 30000);
test("P2 nested, packaged and suffix modules counted once", () => {
  const r = repo();
  for (const d of ["tests", "src/pkg", "venv/sub", "foo bar"])
    mkdirSync(join(r.cwd, d), { recursive: true });
  r.save("tests/__init__.py", "");
  for (const f of [
    "test_root.py",
    "tests/test_x.py",
    "src/pkg/test_x.py",
    "foo bar/extra_test.py",
  ])
    r.save(f, py());
  r.save("venv/sub/test_ignore.py", py(8));
  const out = r.check("--all-findings");
  expect(out.status).toBe("PASS");
  expect(
    out.gates.reduce((n: number, g: { testsRan: number }) => n + g.testsRan, 0),
  ).toBe(4);
  expect(
    out.gates.flatMap((g: { directories: string[] }) => g.directories).sort(),
  ).toEqual([".", "foo bar", "src/pkg", "tests"]);
}, 30000);
