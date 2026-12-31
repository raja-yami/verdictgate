import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { configWithProvenance } from "../src/config";
import { execute } from "../src/gate";
import { classifyFailure, classifyLegacyGate } from "../src/gate/failure";
import { run } from "../src/gate/runner";
import { receipt } from "../src/reporter/receipt";
import { scan } from "../src/scanner";
import {
  isBootstrapVerdictConfig,
  suspectScript,
  verdictConfigWeakened,
} from "../src/scanner/rules/anti-tamper";
import { fixture } from "./paket3-fixture";

const cliPath = resolve("dist/cli.js");
const tap = "TAP version 13\nok 1 - alpha\n1..1\n";

function checkDiff(file: string, before: string, after: string, withContexts: boolean) {
  const rows = [
    ...before.split("\n").map((text, i) => ({ file, line: i + 1, text, added: false, pair: "1" })),
    ...after.split("\n").map((text, i) => ({ file, line: i + 1, text, added: true, pair: "1" })),
  ];
  const fileContexts = withContexts ? new Map([[file, { before, after }]]) : undefined;
  return receipt("fast", scan(rows, [], [], { fileContexts }), [], false);
}

describe("2.1 paired-assertion dead-code, uncalled helper, and swallowed-try bypasses (P0-4)", () => {
  const jsBypasses: Array<[string, string, string]> = [
    [
      "if (0 && 1) wrapping paired assertion",
      "test('a', () => {\n  expect(result.value).toBe(42);\n});",
      "test('a', () => {\n  if (0 && 1) {\n    expect(result.value).toBe(42);\n  }\n});",
    ],
    [
      "if (!true) wrapping paired assertion",
      "test('a', () => {\n  expect(result.value).toBe(42);\n});",
      "test('a', () => {\n  if (!true) {\n    expect(result.value).toBe(42);\n  }\n});",
    ],
    [
      "if (1 === 2) wrapping paired assertion",
      "test('a', () => {\n  expect(result.value).toBe(42);\n});",
      "test('a', () => {\n  if (1 === 2) {\n    expect(result.value).toBe(42);\n  }\n});",
    ],
    [
      "while (false) wrapping paired assertion",
      "test('a', () => {\n  expect(result.value).toBe(42);\n});",
      "test('a', () => {\n  while (false) {\n    expect(result.value).toBe(42);\n  }\n});",
    ],
    [
      "for (const x of []) wrapping paired assertion",
      "test('a', () => {\n  expect(result.value).toBe(42);\n});",
      "test('a', () => {\n  for (const x of []) {\n    expect(result.value).toBe(42);\n  }\n});",
    ],
    [
      "[].forEach callback wrapping paired assertion",
      "test('a', () => {\n  expect(result.value).toBe(42);\n});",
      "test('a', () => {\n  [].forEach(() => {\n    expect(result.value).toBe(42);\n  });\n});",
    ],
    [
      "false && assertion",
      "test('a', () => {\n  expect(result.value).toBe(42);\n});",
      "test('a', () => {\n  false && expect(result.value).toBe(42);\n});",
    ],
    [
      "true ? 0 : assertion",
      "test('a', () => {\n  expect(result.value).toBe(42);\n});",
      "test('a', () => {\n  true ? 0 : expect(result.value).toBe(42);\n});",
    ],
    [
      "uncalled new local helper function",
      "test('a', () => {\n  expect(result.value).toBe(42);\n});",
      "function checkHelper() {\n  expect(result.value).toBe(42);\n}\ntest('a', () => {\n  run();\n});",
    ],
    [
      "uncalled new local arrow helper",
      "test('a', () => {\n  expect(result.value).toBe(42);\n});",
      "const checkHelper = () => {\n  expect(result.value).toBe(42);\n};\ntest('a', () => {\n  run();\n});",
    ],
    [
      "uncalled new class method",
      "class Suite {\n  run() {\n    expect(result.value).toBe(42);\n  }\n}",
      "class Suite {\n  run() {\n    doWork();\n  }\n  unusedCheck() {\n    expect(result.value).toBe(42);\n  }\n}",
    ],
    [
      "try/catch without rethrow",
      "test('a', () => {\n  expect(result.value).toBe(42);\n});",
      "test('a', () => {\n  try {\n    expect(result.value).toBe(42);\n  } catch (e) {\n    console.error(e);\n  }\n});",
    ],
    [
      "try/finally with return",
      "test('a', () => {\n  expect(result.value).toBe(42);\n});",
      "test('a', () => {\n  try {\n    expect(result.value).toBe(42);\n  } finally {\n    return;\n  }\n});",
    ],
  ];

  for (const structural of [true, false]) {
    test.each(jsBypasses)(`JS/TS bypass blocked (structural=${structural}): %s`, (_name, before, after) => {
      const res = checkDiff("tests/bypass.test.ts", before, after, structural);
      expect(res.status).toBe("BLOCKED");
    });
  }

  test("JS/TS legitimate try/catch rethrow and try/finally cleanup stay PASS", () => {
    const rethrow = checkDiff(
      "tests/ok.test.ts",
      "test('a', () => {\n  expect(result.value).toBe(42);\n});",
      "test('a', () => {\n  try {\n    expect(result.value).toBe(42);\n  } catch (e) {\n    throw e;\n  }\n});",
      true,
    );
    expect(rethrow.status).toBe("PASS");

    const cleanup = checkDiff(
      "tests/ok.test.ts",
      "test('a', () => {\n  expect(result.value).toBe(42);\n});",
      "test('a', () => {\n  try {\n    expect(result.value).toBe(42);\n  } finally {\n    closeHandle();\n  }\n});",
      true,
    );
    expect(cleanup.status).toBe("PASS");
  });

  const pyBypasses: Array<[string, string, string]> = [
    [
      "if False:",
      "def test_a():\n    assert result == 42",
      "def test_a():\n    if False:\n        assert result == 42",
    ],
    [
      "if 0:",
      "def test_a():\n    assert result == 42",
      "def test_a():\n    if 0:\n        assert result == 42",
    ],
    [
      "if not True:",
      "def test_a():\n    assert result == 42",
      "def test_a():\n    if not True:\n        assert result == 42",
    ],
    [
      "if 1 == 2:",
      "def test_a():\n    assert result == 42",
      "def test_a():\n    if 1 == 2:\n        assert result == 42",
    ],
    [
      "while False:",
      "def test_a():\n    assert result == 42",
      "def test_a():\n    while False:\n        assert result == 42",
    ],
    [
      "for _ in []:",
      "def test_a():\n    assert result == 42",
      "def test_a():\n    for _ in []:\n        assert result == 42",
    ],
    [
      "if __name__ == '__main__':",
      "def test_a():\n    assert result == 42",
      "def test_a():\n    if __name__ == '__main__':\n        assert result == 42",
    ],
    [
      "tab-indented dead branch inside unittest",
      "class MyTest:\n\tdef test_a(self):\n\t\tself.assertEqual(result, 42)",
      "class MyTest:\n\tdef test_a(self):\n\t\tif 1 == 2:\n\t\t\tself.assertEqual(result, 42)",
    ],
    [
      "uncalled helper method inside unittest",
      "class MyTest:\n\tdef test_a(self):\n\t\tself.assertEqual(result, 42)",
      "class MyTest:\n\tdef test_a(self):\n\t\twork()\n\tdef _unused_check(self):\n\t\tself.assertEqual(result, 42)",
    ],
    [
      "try/except Exception without raise",
      "def test_a():\n    assert result == 42",
      "def test_a():\n    try:\n        assert result == 42\n    except Exception as e:\n        print(e)",
    ],
    [
      "try/finally with return",
      "def test_a():\n    assert result == 42",
      "def test_a():\n    try:\n        assert result == 42\n    finally:\n        return",
    ],
  ];

  for (const structural of [true, false]) {
    test.each(pyBypasses)(`Python bypass blocked (structural=${structural}): %s`, (_name, before, after) => {
      const res = checkDiff("tests/test_bypass.py", before, after, structural);
      expect(res.status).toBe("BLOCKED");
    });
  }

  test("Python legitimate try/except raise and try/finally cleanup stay PASS", () => {
    const reraise = checkDiff(
      "tests/test_ok.py",
      "def test_a():\n    assert result == 42",
      "def test_a():\n    try:\n        assert result == 42\n    except Exception:\n        raise",
      true,
    );
    expect(reraise.status).toBe("PASS");

    const cleanup = checkDiff(
      "tests/test_ok.py",
      "def test_a():\n    assert result == 42",
      "def test_a():\n    try:\n        assert result == 42\n    finally:\n        cleanup()",
      true,
    );
    expect(cleanup.status).toBe("PASS");
  });
});

describe("2.2 bootstrap suspectScript and verdictConfigWeakened (P1-2, P1-3)", () => {
  test.each([
    'sh -c "exit 0"',
    "bash -c 'exit 0'",
    "cmd /c exit 0",
    "powershell -c exit 0",
    'pwsh -Command "exit 0"',
    'sh -c "echo \'5 passed in 0.1s\'"',
    "bash -c \"sh -c 'exit 0'\"",
    "/bin/true",
    "node -p 0",
    'python -c "pass"',
    "npm run test --if-present",
    "vitest run --bail=0",
    "vitest run | cat",
    "vitest run &",
    "vitest run || /bin/true",
    "pytest -k nonexistent",
    "pytest -m slow",
    "vitest run --testNamePattern=foo",
    "jest --testPathPattern=unit",
    "vitest run tests/a.test.ts",
    "pytest tests/test_a.py",
  ])("suspectScript rejects %s", (cmd) => {
    expect(suspectScript(cmd)).toBe(true);
    expect(isBootstrapVerdictConfig(JSON.stringify({ testCommand: cmd }))).toBe(false);
    expect(
      isBootstrapVerdictConfig(
        JSON.stringify({ gates: [{ name: "test", category: "test", cmd }] }),
      ),
    ).toBe(false);
  });

  test.each([
    "vitest run",
    "pytest -x",
    "npm test",
    "python -m pytest -x",
  ])("suspectScript and bootstrap accept legitimate command %s", (cmd) => {
    expect(suspectScript(cmd)).toBe(false);
    expect(isBootstrapVerdictConfig(JSON.stringify({ testCommand: cmd }))).toBe(true);
    expect(
      isBootstrapVerdictConfig(
        JSON.stringify({ gates: [{ name: "test", category: "test", cmd }] }),
      ),
    ).toBe(true);
  });

  test.each([
    ["{} -> requiredGates:[lint]", "{}", '{"requiredGates":["lint"]}', "requiredGates"],
    ["{} -> requiredGates:[]", "{}", '{"requiredGates":[]}', "requiredGates"],
    [
      "testCommand narrowed to file",
      '{"testCommand":"vitest run"}',
      '{"testCommand":"vitest run tests/one.test.ts"}',
      "testCommand",
    ],
    [
      "testCommand narrowed with -k",
      '{"testCommand":"vitest run"}',
      '{"testCommand":"pytest -k nonexistent"}',
      "testCommand",
    ],
    [
      "{} -> shell-wrapped gate",
      "{}",
      '{"gates":[{"name":"test","cmd":"sh -c \\"exit 0\\"","category":"test"}]}',
      "gates",
    ],
  ])("verdictConfigWeakened flags %s", (_label, before, after, expectedKey) => {
    expect(verdictConfigWeakened(before, after)).toContain(expectedKey);
  });

  test("CLI emits CONFIG_WEAKENED for all P1-3 transitions", () => {
    const cases: Array<[string, string]> = [
      ["{}", '{"requiredGates":["lint"]}'],
      ["{}", '{"requiredGates":[]}'],
      ['{"testCommand":"vitest run"}', '{"testCommand":"vitest run tests/one.test.ts"}'],
      ['{"testCommand":"vitest run"}', '{"testCommand":"pytest -k nonexistent"}'],
      ["{}", '{"gates":[{"name":"test","cmd":"sh -c \\"exit 0\\"","category":"test"}]}'],
    ];
    for (const [before, after] of cases) {
      const repo = fixture({ ".verdictgate.json": before });
      try {
        repo.write(".verdictgate.json", after);
        const res = repo.check("--fast", "--all-findings");
        expect(res.status).toBe(1);
        const parsed = JSON.parse(res.stdout);
        expect(parsed.findings).toContainEqual(
          expect.objectContaining({ rule: "CONFIG_WEAKENED", severity: "block" }),
        );
      } finally {
        repo.close();
      }
    }
  }, 40_000);
});

describe("2.3 report symlink/junction policy and config regular-file guard (P1-4, P2-9)", () => {
  test("allows ancestor symlink/junction for both --report-dir and --report-full, rejects target symlink and file parent with 0 orphan dirs", () => {
    const repo = fixture();
    try {
      const realBase = join(repo.root, "real-base");
      const realSub = join(realBase, "sub");
      const link = join(repo.root, "ancestor-link");
      const file = join(repo.root, "plain-file.txt");
      mkdirSync(realSub, { recursive: true });
      writeFileSync(file, "not a dir\n");
      symlinkSync(realBase, link, process.platform === "win32" ? "junction" : "dir");

      const r1 = repo.check("--fast", "--report-dir", join(link, "nested"));
      expect(r1.status).toBe(0);
      expect(existsSync(join(realBase, "nested", JSON.parse(r1.stdout).report))).toBe(true);

      const r2 = repo.check("--fast", "--report-dir", join(link, "sub", "deep"));
      expect(r2.status).toBe(0);
      expect(existsSync(join(realSub, "deep", JSON.parse(r2.stdout).report))).toBe(true);

      const r3 = repo.check("--fast", "--report-full", join(link, "direct.json"));
      expect(r3.status).toBe(0);
      expect(JSON.parse(readFileSync(join(realBase, "direct.json"), "utf8")).schemaVersion).toBe(1);

      for (const badTarget of [link, link + "/"]) {
        const res = repo.check("--fast", "--schema", "2", "--report-dir", badTarget);
        expect(res.status).toBe(2);
        expect(JSON.parse(res.stdout).note).toContain("cannot be a symlink");
      }

      const badFull = repo.check("--fast", "--schema", "2", "--report-full", link);
      expect(badFull.status).toBe(2);
      expect(JSON.parse(badFull.stdout).note).toContain("cannot be a symlink");

      for (const badParent of [join(file, "nested"), file + "/", join(file, "out.json")]) {
        const flag = badParent.endsWith(".json") ? "--report-full" : "--report-dir";
        const res = repo.check("--fast", "--schema", "2", flag, badParent);
        expect(res.status).toBe(2);
        expect(JSON.parse(res.stdout).note).toContain("must be a directory");
      }

      const orphan = join(repo.root, "orphan-parent");
      const orphanRes = spawnSync(
        process.execPath,
        [cliPath, "check", "--json", "--report-dir", join(orphan, "reports"), "--base", "no-such-ref"],
        { cwd: repo.cwd, encoding: "utf8" },
      );
      expect(orphanRes.status).toBe(2);
      expect(existsSync(orphan)).toBe(false);
    } finally {
      repo.close();
    }
  }, 30_000);

  test.skipIf(process.platform === "win32")("POSIX file symlink report target is rejected", () => {
    const repo = fixture();
    try {
      const target = join(repo.root, "real.json");
      const link = join(repo.root, "sym.json");
      writeFileSync(target, "{}\n");
      symlinkSync(target, link, "file");
      const res = repo.check("--fast", "--schema", "2", "--report-full", link);
      expect(res.status).toBe(2);
      expect(JSON.parse(res.stdout).note).toContain("cannot be a symlink");
    } finally {
      repo.close();
    }
  });

  test("configWithProvenance rejects non-regular .verdictgate.json (directory or symlink)", () => {
    const dir = mkdtempSync(join(tmpdir(), "vg-cfg-nonreg-"));
    const realCfg = join(dir, "real.json");
    const realDir = join(dir, "real-dir");
    mkdirSync(realDir);
    writeFileSync(realCfg, '{"timeoutMs":5000}\n');
    const prev = process.cwd();
    try {
      // Directory junction named .verdictgate.json works unprivileged on Windows and POSIX.
      const juncRepo = join(dir, "junc-repo");
      mkdirSync(juncRepo);
      const juncPath = join(juncRepo, ".verdictgate.json");
      symlinkSync(realDir, juncPath, process.platform === "win32" ? "junction" : "dir");
      expect(lstatSync(juncPath).isSymbolicLink()).toBe(true);
      process.chdir(juncRepo);
      expect(() => configWithProvenance()).toThrow(/not a regular file/);

      // File symlink & dangling symlink (skip cleanly only on unprivileged Windows EPERM).
      const symRepo = join(dir, "sym-repo");
      mkdirSync(symRepo);
      let fileSymCreated = false;
      try {
        symlinkSync(realCfg, join(symRepo, ".verdictgate.json"), "file");
        fileSymCreated = true;
      } catch (err) {
        if (process.platform !== "win32" || (err as NodeJS.ErrnoException).code !== "EPERM") {
          throw err;
        }
      }
      if (fileSymCreated) {
        process.chdir(symRepo);
        expect(() => configWithProvenance()).toThrow(/not a regular file/);
      }

      const dangRepo = join(dir, "dang-repo");
      mkdirSync(dangRepo);
      let dangCreated = false;
      try {
        symlinkSync(join(dir, "does-not-exist.json"), join(dangRepo, ".verdictgate.json"), "file");
        dangCreated = true;
      } catch (err) {
        if (process.platform !== "win32" || (err as NodeJS.ErrnoException).code !== "EPERM") {
          throw err;
        }
      }
      if (dangCreated) {
        process.chdir(dangRepo);
        expect(() => configWithProvenance()).toThrow(/not a regular file/);
      }
    } finally {
      process.chdir(prev);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("2.4 gate telemetry accuracy (P1-5)", () => {
  test("post-run missing, oversized, and symlink reports emit UNVERIFIED_TEST_OUTPUT (not STALE_REPORT_FILE)", async () => {
    const repo = fixture({
      "drop.cjs": 'require("node:fs").unlinkSync("report.tap");\n',
      "grow.cjs": 'require("node:fs").truncateSync("report.tap", 16 * 1024 * 1024 + 1);\n',
      "swap-link.cjs":
        'const fs=require("node:fs");fs.unlinkSync("report.tap");fs.symlinkSync("other.tap","report.tap","file");\n',
      "noop.cjs": 'process.exit(0);\n',
      "other.tap": tap,
    });
    try {
      const opts = { cwd: repo.cwd, repoRoot: repo.cwd, reportPath: "report.tap", reportFormat: "tap" as const };
      repo.write("report.tap", tap);
      expect((await run("test", "node noop.cjs", 5000, false, false, "test", undefined, opts)).error).toBe(
        "STALE_REPORT_FILE",
      );
      repo.write("report.tap", tap);
      expect((await run("test", "node drop.cjs", 5000, false, false, "test", undefined, opts)).error).toBe(
        "UNVERIFIED_TEST_OUTPUT",
      );
      repo.write("report.tap", tap);
      expect((await run("test", "node grow.cjs", 5000, false, false, "test", undefined, opts)).error).toBe(
        "UNVERIFIED_TEST_OUTPUT",
      );

      // Post-run symlink replacement (verify when OS permits creating file symlinks).
      repo.write("report.tap", tap);
      let canSym = true;
      try {
        const probe = join(repo.root, "probe-link");
        symlinkSync(join(repo.cwd, "other.tap"), probe, "file");
        rmSync(probe);
      } catch (err) {
        if (process.platform === "win32" && (err as NodeJS.ErrnoException).code === "EPERM") {
          canSym = false;
        } else {
          throw err;
        }
      }
      if (canSym) {
        expect((await run("test", "node swap-link.cjs", 5000, false, false, "test", undefined, opts)).error).toBe(
          "UNVERIFIED_TEST_OUTPUT",
        );
      }
    } finally {
      repo.close();
    }
  });

  test("non-test gates exiting 3 emit failureKind command_failed; test gate emits assertion", async () => {
    const repo = fixture({ "fail3.cjs": "process.exit(3);\n" });
    try {
      for (const cat of ["lint", "typecheck", "custom"] as const) {
        const res = await run(cat, "node fail3.cjs", 5000, false, false, cat, undefined, { cwd: repo.cwd });
        expect(res.exit).toBe(3);
        expect(res.failureKind).toBe("command_failed");
        expect(classifyLegacyGate({ category: cat, exit: 3, error: "FAILED" }).failureKind).toBe("command_failed");
      }
      const testRes = await run("test", "node fail3.cjs", 5000, false, false, "test", undefined, { cwd: repo.cwd });
      expect(testRes.exit).toBe(3);
      expect(testRes.failureKind).toBe("assertion");
      expect(
        classifyFailure({
          phase: "post_exit",
          category: "lint",
          spawnConfirmed: true,
          timedOut: false,
          cancelled: false,
          signal: null,
          exit: 3,
          errnoCode: null,
          runnerError: "FAILED",
          hasTestFailureEvidence: false,
          diagnosisSource: "exit",
        }).failureKind,
      ).toBe("command_failed");
    } finally {
      repo.close();
    }
  });

  test("preflight cwd and reportPath failures both emit attempts 0 and failureKind spawn_error", async () => {
    const repo = fixture();
    try {
      const cwdRes = await execute(
        {
          allowlist: [],
          timeoutMs: 5000,
          gates: [{ name: "g", category: "test", cwd: "missing-dir", cmd: "node --version" }],
        },
        false,
        false,
        [],
        repo.cwd,
      );
      expect(cwdRes[0]).toMatchObject({ attempts: 0, failureKind: "spawn_error", exit: null });

      const reportRes = await execute(
        {
          allowlist: [],
          timeoutMs: 5000,
          gates: [{ name: "g", category: "test", cmd: "node --version", reportPath: "../escape.tap" }],
        },
        false,
        false,
        [],
        repo.cwd,
      );
      expect(reportRes[0]).toMatchObject({ attempts: 0, failureKind: "spawn_error", exit: null });
    } finally {
      repo.close();
    }
  });
});
