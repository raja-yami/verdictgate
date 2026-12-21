import { test, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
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
  cwd = mkdtempSync(join(tmpdir(), "anti "));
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
  save(".antibluff.json", '{"allowlist":["src/**"],"testCommand":"exit 5"}');
  const r = cli("check", "--json");
  expect(r.status).toBe(1);
  expect(JSON.parse(r.stdout).gates).toEqual([]);
});
test("repeated installation", () => {
  save("AGENTS.md", "existing");
  for (let i = 0; i < 2; i++)
    expect(cli("init", "--all", "--hook").status).toBe(0);
  expect(
    readFileSync(join(cwd, "AGENTS.md"), "utf8").split("antibluff:start"),
  ).toHaveLength(2);
  expect(cli("check", "--fast").status).toBe(0);
  save(".git/hooks/pre-commit", "custom");
  expect(cli("init", "--hook").status).toBe(2);
  expect(readFileSync(join(cwd, ".git/hooks/pre-commit"), "utf8")).toBe(
    "custom",
  );
});
test("invalid committed configuration", () => {
  save(".antibluff.json", '{"timeoutMs":-2}');
  git("add", ".antibluff.json");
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
