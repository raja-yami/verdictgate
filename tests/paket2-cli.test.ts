import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";

const CLI = resolve("dist/cli.js");
let dir: string;

function git(cwd: string, ...args: string[]) {
  const res = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
  });
  if (res.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${res.stderr}`);
  }
  return res.stdout;
}

function cli(cwd: string, ...args: string[]) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
  });
}

function initRepo(cfg: Record<string, unknown>) {
  git(dir, "init");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.com");
  writeFileSync(
    join(dir, ".verdictgate.json"),
    JSON.stringify(cfg, null, 2) + "\n",
  );
  writeFileSync(join(dir, "a.js"), "export const x = 1;\n");
  git(dir, "add", ".");
  git(dir, "commit", "-m", "init");
  writeFileSync(join(dir, "a.js"), "export const x = 2;\n");
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "vg-p2-cli-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

test("T7/T8: v2 stdout and --report-full match on pass and include all 5 new gate keys", () => {
  writeFileSync(
    join(dir, "pass.cjs"),
    "process.stdout.write('TAP version 13\\nok 1 - ok\\n1..1\\n');\n",
  );
  initRepo({
    allowlist: [],
    timeoutMs: 10000,
    gates: [{ name: "test", cmd: "node pass.cjs", category: "test" }],
  });
  const outDir = mkdtempSync(join(tmpdir(), "vg-p2-out-"));
  try {
    const reportPath = join(outDir, "v2.json");
    const r = cli(dir, "check", "--json", "--schema", "2", "--report-full", reportPath);
    expect(r.status).toBe(0);
    const stdoutParsed = JSON.parse(r.stdout);
    const fileParsed = JSON.parse(readFileSync(reportPath, "utf8"));
    expect(stdoutParsed.gates).toEqual(fileParsed.gates);
    expect(stdoutParsed.gates[0]).toMatchObject({
      failureKind: null,
      attempts: 1,
      exitCodeSigned: 0,
      exitCodeLabel: null,
      signal: null,
    });
    expect("infraFailure" in stdoutParsed.gates[0]).toBe(false);

    // v1 --all-findings and v1 audit file must strip all 5 new gate fields + infraFailure.
    const v1Report = join(outDir, "v1.json");
    const r1 = cli(dir, "check", "--json", "--all-findings", "--report-full", v1Report);
    expect(r1.status).toBe(0);
    const v1Stdout = JSON.parse(r1.stdout);
    const v1File = JSON.parse(readFileSync(v1Report, "utf8"));
    for (const g of [...v1Stdout.gates, ...v1File.gates]) {
      for (const k of [
        "failureKind",
        "attempts",
        "exitCodeSigned",
        "exitCodeLabel",
        "signal",
        "infraFailure",
      ]) {
        expect(k in g).toBe(false);
      }
    }
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
}, 20000);

test("T8: CLI classifies unconfirmed exit 127 as BLOCKED/1 assertion (not ERROR/2)", () => {
  writeFileSync(join(dir, "exit127.cjs"), "process.exit(127);\n");
  initRepo({
    allowlist: [],
    timeoutMs: 10000,
    gates: [{ name: "test", cmd: "node exit127.cjs", category: "test" }],
  });
  const r = cli(dir, "check", "--json", "--schema", "2");
  expect(r.status).toBe(1);
  const data = JSON.parse(r.stdout);
  expect(data.status).toBe("BLOCKED");
  expect(data.gates[0]).toMatchObject({
    exit: 127,
    exitCodeSigned: 127,
    exitCodeLabel: null,
    failureKind: "assertion",
    attempts: 1,
    signal: null,
  });
}, 20000);

test("T8: CLI classifies real timeout as BLOCKED/1 timeout with exit null", () => {
  writeFileSync(join(dir, "hang.cjs"), "setTimeout(() => {}, 10000);\n");
  initRepo({
    allowlist: [],
    timeoutMs: 150,
    gates: [{ name: "test", cmd: "node hang.cjs", category: "test" }],
  });
  const r = cli(dir, "check", "--json", "--schema", "2");
  expect(r.status).toBe(1);
  const data = JSON.parse(r.stdout);
  expect(data.status).toBe("BLOCKED");
  expect(data.gates[0]).toMatchObject({
    exit: null,
    exitCodeSigned: null,
    exitCodeLabel: null,
    failureKind: "timeout",
    attempts: 1,
    signal: null,
    error: "TIMEOUT",
  });
}, 20000);
