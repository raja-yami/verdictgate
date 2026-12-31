import { test, expect, beforeEach, afterEach } from "vitest";
import {
  statSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
let cwd: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd });
const cli = (...args: string[]) =>
  spawnSync(process.execPath, [resolve("dist/cli.js"), ...args], {
    cwd,
    encoding: "utf8",
  });
const save = (file: string, text: string) =>
  writeFileSync(join(cwd, file), text);
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "verdictgate "));
  git("init", "-q");
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));
test("index, working tree and untracked", () => {
  save("a.ts", 'it.skip("x")\n');
  git("add", "a.ts");
  save("a.ts", 'it.skip("x")\nconsole.log(x)\n');
  save("b.py", "x=1\n# noqa");
  const r = cli("check", "--fast", "--json");
  expect(r.status).toBe(1);
  expect(
    JSON.parse(r.stdout).findings.map((f: { line: number }) => f.line),
  ).toEqual([1, 2, 2]);
});
test("zero tests even on exit 0", () => {
  save(
    "package.json",
    JSON.stringify({ scripts: { test: "node -e \"console.log(0,'tests')\"" } }),
  );
  save("a.js", "1");
  const r = cli("check", "--json");
  expect(r.status).toBe(1);
  expect(JSON.parse(r.stdout).gates[0]).toMatchObject({
    exit: 0,
    error: "ZERO_TESTS",
  });
});
test("warn and strict", () => {
  save("b.ts", "// TODO");
  expect(cli("check", "--fast").status).toBe(0);
  expect(cli("check", "--strict", "--no-exec").status).toBe(1);
});
test("untrusted changes", () => {
  save(".verdictgate.json", '{"allowlist":["src/**"],"testCommand":"exit 5"}');
  const r = cli("check", "--json");
  expect(r.status).toBe(1);
  expect(JSON.parse(r.stdout).gates).toEqual([]);
});
test("repeated installation", () => {
  save("AGENTS.md", "existing");
  for (let i = 0; i < 2; i++)
    expect(cli("init", "--all", "--hook").status).toBe(0);
  expect(
    readFileSync(join(cwd, "AGENTS.md"), "utf8").split("verdictgate:start"),
  ).toHaveLength(2);
  expect(cli("check", "--fast").status).toBe(0);
  save(".git/hooks/pre-commit", "custom");
  expect(cli("init", "--hook").status).toBe(2);
  expect(readFileSync(join(cwd, ".git/hooks/pre-commit"), "utf8")).toBe(
    "custom",
  );
});
test("invalid committed configuration", () => {
  save(".verdictgate.json", '{"timeoutMs":-2}');
  git("add", ".verdictgate.json");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.org",
    "commit",
    "-qm",
    "config",
  );
  expect(cli("check", "--json").status).toBe(2);
});
test("multiple failing scripts retain exit codes", () => {
  save(
    "package.json",
    JSON.stringify({
      scripts: {
        typecheck: 'node -e "process.exit(3)"',
        test: 'node -e "process.exit(4)"',
      },
    }),
  );
  const r = cli("check", "--json");
  expect(r.status).toBe(1);
  expect(
    JSON.parse(r.stdout).gates.map((g: { exit: number }) => g.exit),
  ).toEqual([3, 4]);
}, 20000);
test("init twice preserves user content and installs identical adapters", () => {
  const files = [
    "AGENTS.md",
    "CLAUDE.md",
    ".agents/skills/verdictgate/SKILL.md",
    ".cursor/rules/verdictgate.mdc",
    ".git/hooks/pre-commit",
  ];
  save("AGENTS.md", "user rules\r\n");
  save("CLAUDE.md", "custom text");
  const snapshot = () =>
    files.map((file) => readFileSync(join(cwd, file), "utf8"));
  expect(cli("init", "--all", "--hook").status).toBe(0);
  const first = snapshot();
  expect(cli("init", "--all", "--hook").status).toBe(0);
  expect(snapshot()).toEqual(first);
  expect(first[0].startsWith("user rules\r\n")).toBe(true);
  expect(first[1].startsWith("custom text\n")).toBe(true);
  for (const text of first.slice(0, 2)) {
    expect(text.split("<!-- verdictgate:start -->")).toHaveLength(2);
    expect(text.split("<!-- verdictgate:end -->")).toHaveLength(2);
  }
  expect(first[4].split("# verdictgate pre-commit")).toHaveLength(2);
  expect(first[4]).not.toContain("\r");
  if (process.platform !== "win32")
    expect(statSync(join(cwd, files[4])).mode & 0o777).toBe(0o755);
});
test("portable release scripts", () => {
  for (const [file, shebang] of [
    ["dist/cli.js", "#!/usr/bin/env node"],
    ["templates/pre-commit.sh", "#!/bin/sh"],
  ]) {
    const data = readFileSync(file, "utf8");
    expect(data.split("\n")[0]).toBe(shebang);
    expect(data).not.toContain("\r\n");
  }
});
import { existsSync, unlinkSync } from "node:fs";
function baseline() {
  git("add", ".");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.org",
    "commit",
    "-qm",
    "baseline",
  );
}
function check() {
  return JSON.parse(cli("check", "--fast", "--json").stdout);
}
test("rename and net removal", () => {
  save(
    "old.test.ts",
    "// setup for the test case\nexpect(a).toBe(2)\nexpect(b).toBe(3)\n// trailing lines\n",
  );
  baseline();
  git("mv", "old.test.ts", "new.test.ts");
  expect(check().findings).toEqual([]);
  save(
    "new.test.ts",
    "// setup for the test case\nexpect(a).toBe(2)\n// trailing lines\n",
  );
  git("add", ".");
  expect(check().findings[0].rule).toBe("ASSERTION_REMOVED");
});
test("context outside hunks, prose and indentation", () => {
  save("tsconfig.json", '{\n  "strict": true\n}');
  save("a.ts", "/**\n * example\n */");
  save("a.py", '"""\nexample\n"""');
  save("AGENTS.md", "VerdictGate is useful.\n");
  baseline();
  save("tsconfig.json", '{\n    "strict": true\n}');
  save("a.ts", '/**\n * test.only("x"); try {} catch {} console.log(1)\n */');
  save("a.py", '"""\nconsole.log(1)\n"""');
  save("AGENTS.md", "");
  expect(check().findings).toEqual([]);
  save("tsconfig.json", '{\n   "strict": false\n}');
  expect(check().findings[0].rule).toBe("CONFIG_WEAKENED");
});
test("managed content and config", () => {
  save(
    "AGENTS.md",
    "<!-- verdictgate:start -->\nrequired\n<!-- verdictgate:end -->",
  );
  save(".verdictgate.json", "{}");
  baseline();
  save(
    "AGENTS.md",
    "<!-- verdictgate:start -->\noptional\n<!-- verdictgate:end -->",
  );
  save(".verdictgate.json", '{"rules":{"TEST_SKIPPED":false}}');
  expect(
    check()
      .findings.map((f: { file: string }) => f.file)
      .sort(),
  ).toEqual([".verdictgate.json", "AGENTS.md"]);
});
test.each([
  ["test", "echo ok"],
  ["lint", "true"],
  ["typecheck", "exit 0"],
])("no-op %s", (name, cmd) => {
  save("package.json", JSON.stringify({ scripts: { [name]: "real" } }));
  baseline();
  save("package.json", JSON.stringify({ scripts: { [name]: cmd } }));
  expect(check().findings[0].rule).toBe("CONFIG_WEAKENED");
});
test("missing script command blocks with an informational gate diagnostic", () => {
  save(
    "package.json",
    JSON.stringify({
      scripts: { typecheck: "node -v", test: "missing_vg_command_6725" },
    }),
  );
  const r = cli("check", "--json");
  expect(r.status).toBe(1);
  const data = JSON.parse(r.stdout);
  expect(data.status).toBe("BLOCKED");
  expect(data.gates).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ name: "typecheck", exit: 0 }),
      expect.objectContaining({
        name: "test",
        error: expect.stringContaining("unavailable"),
      }),
    ]),
  );
}, 20000);
test("preflight before writes and up to date messages", () => {
  save("CLAUDE.md", "<!-- verdictgate:start -->");
  expect(cli("init", "--all", "--hook").status).toBe(2);
  for (const file of [
    "AGENTS.md",
    ".agents",
    ".cursor",
    ".git/hooks/pre-commit",
  ])
    expect(existsSync(join(cwd, file))).toBe(false);
  save("CLAUDE.md", "notes");
  const first = cli("init", "--all", "--hook");
  expect(first.stdout).toContain("Created AGENTS.md");
  expect(first.stdout).toContain("Updated CLAUDE.md");
  expect(cli("init", "--all", "--hook").stdout).toContain(
    "Up to date AGENTS.md",
  );
  unlinkSync(join(cwd, ".git/hooks/pre-commit"));
  expect(check().findings[0].rule).toBe("VERDICTGATE_TAMPERED");
});
test("oversized tracked and untracked file", () => {
  save("huge.ts", "x".repeat(1048577));
  expect(check().note).toContain("huge.ts");
  git("add", "huge.ts");
  expect(check().note).toContain("huge.ts");
});
test("fenced examples still allow installation outside code", () => {
  const original =
    "\x60\x60\x60md\n<!-- verdictgate:start -->\nexample\n<!-- verdictgate:end -->\n\x60\x60\x60\n";
  save("AGENTS.md", original);
  expect(cli("init", "--all").status).toBe(0);
  const contents = readFileSync(join(cwd, "AGENTS.md"), "utf8");
  expect(contents.startsWith(original + "<!-- verdictgate:start -->")).toBe(
    true,
  );
  expect(check().findings).toEqual([]);
});
test("no-exec mode and strict evidence on warning only", () => {
  save("a.ts", "// TODO fix");
  const r = cli("check", "--no-exec", "--strict", "--json");
  expect(r.status).toBe(1);
  expect(JSON.parse(r.stdout)).toMatchObject({
    mode: "no-exec",
    status: "BLOCKED",
    summary: { blockers: 1, warnings: 0 },
    findings: [{ rule: "TODO_ADDED", severity: "block" }],
  });
});
test("root formatter config does not launch pytest", () => {
  save("pyproject.toml", "[tool.black]\nline-length=88");
  const r = JSON.parse(cli("check", "--json").stdout);
  expect(r.gates).toEqual([]);
  expect(r.status).toBe("WARN");
  expect(r.findings[0].rule).toBe("NO_TEST_GATE");
});
test("staged file retains independent multiline context", () => {
  save("a.js", "/*\nexample\n*/");
  baseline();
  save("a.js", "/*\nconsole.log(1)\n*/");
  git("add", "a.js");
  save("a.js", "console.log(1)\n");
  expect(check().findings.map((f: { line: number }) => f.line)).toEqual([1]);
});
