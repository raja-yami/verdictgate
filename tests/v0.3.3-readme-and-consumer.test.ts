import { test, expect } from "vitest";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { onTestFinished } from "vitest";
import { config } from "../src/config";
import { repo } from "./repo";

function put(base: string, file: string, body: string) {
  const full = join(base, file);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, body);
}

function runNpm(cwd: string, args: string[]) {
  const win = process.platform === "win32";
  const res = spawnSync(win ? "npm.cmd" : "npm", args, {
    cwd,
    encoding: "utf8",
    shell: win,
  });
  if (res.status !== 0) {
    throw Error(
      `npm ${args.join(" ")} failed (exit ${res.status}):\n${res.stdout}\n${res.stderr}`,
    );
  }
  return res;
}

function extractReadmeConfig(): string {
  const readme = readFileSync(resolve("README.md"), "utf8");
  const sectionIdx = readme.indexOf("## Konfigurasi `.verdictgate.json`");
  expect(sectionIdx).toBeGreaterThan(-1);
  const rest = readme.slice(sectionIdx);
  const match = /```json\n([\s\S]*?)\n```/.exec(rest);
  expect(match?.[1]).toBeTruthy();
  return match![1];
}

test("F06: README monorepo config example passes schema validation and runtime check", () => {
  const readme = readFileSync(resolve("README.md"), "utf8");
  expect(readme).toContain("manifest.scope");
  expect(readme).toContain('"global"');
  expect(readme).toContain('"selected"');
  expect(readme).toMatch(/Schema v2[\s\S]{0,160}diffSha256/);
  expect(readme).toMatch(/Schema v1[\s\S]{0,160}diffSha256/);

  const rawConfig = extractReadmeConfig();
  const r = repo();
  put(r.cwd, ".verdictgate.json", rawConfig + "\n");
  const loaded = config(join(r.cwd, ".verdictgate.json"));
  expect(loaded.requiredGates).toEqual(["typecheck", "test"]);
  expect(loaded.gates?.some((g) => g.category === "typecheck")).toBe(true);
  expect(loaded.manifest?.scope).toBe("global");

  put(
    r.cwd,
    "apps/web/package.json",
    JSON.stringify(
      {
        name: "web",
        scripts: {
          typecheck: "node -e \"process.exit(0)\"",
          lint: "node -e \"process.exit(0)\"",
          test: "node -e \"console.log('TAP version 13\\nok 1 - web ok\\n1..1')\"",
        },
      },
      null,
      2,
    ) + "\n",
  );
  put(r.cwd, "apps/web/src/app.ts", "export const page = 1;\n");
  put(r.cwd, "src/logger.ts", "export const log = (m: string) => m;\n");
  r.commit();

  put(r.cwd, "apps/web/src/app.ts", "export const page = 2;\n");
  const res = r.cli("check", "--strict", "--json", "--schema", "2");
  expect(res.status).toBe(0);
  const data = JSON.parse(res.stdout);
  expect(data.status).toBe("PASS");
  expect(data.exitCode).toBe(0);
  expect(data.coverage.missingRequiredGates).toEqual([]);
  expect(data.coverage.complete).toBe(true);
}, 30000);

test("F08: offline tarball consumer install, idempotent init, --staged and hook parity", () => {
  const scratch = mkdtempSync(join(tmpdir(), "vg-tarball-"));
  onTestFinished(() =>
    rmSync(scratch, { recursive: true, force: true, maxRetries: 5 }),
  );
  const packDir = join(scratch, "packs");
  const helperSrc = join(scratch, "helper-pkg");
  const consumer = join(scratch, "consumer");
  mkdirSync(packDir, { recursive: true });
  mkdirSync(helperSrc, { recursive: true });
  mkdirSync(consumer, { recursive: true });

  // Pack VerdictGate WITHOUT running prepack so dist/cli.js is never deleted mid-test run.
  const vgPack = runNpm(process.cwd(), [
    "pack",
    "--ignore-scripts",
    "--pack-destination",
    packDir,
  ]);
  const vgTgzName = vgPack.stdout.trim().split(/\r?\n/).pop()!.trim();
  const vgTgz = join(packDir, vgTgzName);

  // Create and pack a tiny local runtime helper dependency.
  put(
    helperSrc,
    "package.json",
    JSON.stringify({
      name: "vg-fixture-dep",
      version: "1.0.0",
      type: "module",
      main: "./index.mjs",
    }) + "\n",
  );
  put(helperSrc, "index.mjs", "export const double = (n) => n * 2;\n");
  const helperPack = runNpm(helperSrc, ["pack", "--pack-destination", packDir]);
  const helperTgzName = helperPack.stdout.trim().split(/\r?\n/).pop()!.trim();
  const helperTgz = join(packDir, helperTgzName);

  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: consumer, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "core.autocrlf", "false");
  put(consumer, ".gitignore", "node_modules/\n");
  put(
    consumer,
    "package.json",
    JSON.stringify(
      {
        name: "consumer-app",
        version: "1.0.0",
        type: "module",
        scripts: {
          test: "node --test test/math.test.mjs",
        },
      },
      null,
      2,
    ) + "\n",
  );

  // Install both tarballs 100% offline.
  runNpm(consumer, [
    "install",
    "--offline",
    "--no-audit",
    "--no-fund",
    "--save-dev",
    vgTgz,
  ]);
  runNpm(consumer, [
    "install",
    "--offline",
    "--no-audit",
    "--no-fund",
    "--save",
    helperTgz,
  ]);

  // Verify 0 runtime dependencies in installed verdictgate package.
  const installedPkg = JSON.parse(
    readFileSync(join(consumer, "node_modules", "verdictgate", "package.json"), "utf8"),
  );
  expect(Object.keys(installedPkg.dependencies ?? {})).toEqual([]);

  const vgCli = join(consumer, "node_modules", "verdictgate", "dist", "cli.js");
  const runVg = (...args: string[]) =>
    spawnSync(process.execPath, [vgCli, ...args], {
      cwd: consumer,
      encoding: "utf8",
    });

  // Init --all --hook twice must be idempotent.
  const adapters = [
    "AGENTS.md",
    "CLAUDE.md",
    ".agents/skills/verdictgate/SKILL.md",
    ".cursor/rules/verdictgate.mdc",
    ".git/hooks/pre-commit",
  ];
  const init1 = runVg("init", "--all", "--hook");
  expect(init1.status).toBe(0);
  const snap1 = adapters.map((f) => readFileSync(join(consumer, f), "utf8"));

  const init2 = runVg("init", "--all", "--hook");
  expect(init2.status).toBe(0);
  expect(init2.stdout).toContain("Up to date");
  const snap2 = adapters.map((f) => readFileSync(join(consumer, f), "utf8"));
  expect(snap2).toEqual(snap1);

  put(
    consumer,
    "src/math.mjs",
    "import { double } from 'vg-fixture-dep';\nexport const calc = (n) => double(n);\n",
  );
  put(
    consumer,
    "test/math.test.mjs",
    `import test from 'node:test';
import assert from 'node:assert/strict';
import { calc } from '../src/math.mjs';

test('calc doubles input via installed dep', () => {
  assert.equal(calc(21), 42);
});
`,
  );
  git("add", ".");
  git(
    "-c",
    "user.name=Consumer",
    "-c",
    "user.email=consumer@example.org",
    "commit",
    "-qm",
    "baseline",
  );

  // Stage a valid edit, leave a broken unstaged edit in working tree.
  put(
    consumer,
    "src/math.mjs",
    "import { double } from 'vg-fixture-dep';\nexport const calc = (n) => double(Number(n));\n",
  );
  git("add", "src/math.mjs");
  put(consumer, "src/math.mjs", "export const calc = () => -1; // unstaged\n");

  const stagedCheck = runVg("check", "--staged", "--strict", "--json");
  expect(stagedCheck.status).toBe(0);
  expect(JSON.parse(stagedCheck.stdout).status).toBe("PASS");

  // Commit runs the installed pre-commit hook against staged snapshot -> exit 0.
  const hookPass = spawnSync(
    "git",
    [
      "-c",
      "user.name=Consumer",
      "-c",
      "user.email=consumer@example.org",
      "commit",
      "-m",
      "valid update",
    ],
    { cwd: consumer, encoding: "utf8" },
  );
  expect(hookPass.status).toBe(0);

  // Stage a broken edit -> hook blocks commit (exit != 0).
  put(consumer, "src/math.mjs", "export const calc = () => 0;\n");
  git("add", "src/math.mjs");
  const hookBlock = spawnSync(
    "git",
    [
      "-c",
      "user.name=Consumer",
      "-c",
      "user.email=consumer@example.org",
      "commit",
      "-m",
      "broken update",
    ],
    { cwd: consumer, encoding: "utf8" },
  );
  expect(hookBlock.status).not.toBe(0);
}, 120000);
