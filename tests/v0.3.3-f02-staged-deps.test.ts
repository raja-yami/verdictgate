import { test, expect } from "vitest";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { repo } from "./repo";

function put(r: ReturnType<typeof repo>, file: string, body: string) {
  const full = join(r.cwd, file);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, body);
}

function setupNodeConsumer() {
  const r = repo();
  put(r, ".gitignore", "node_modules/\n");
  put(
    r,
    "package.json",
    JSON.stringify(
      {
        name: "f02-consumer",
        version: "1.0.0",
        type: "module",
        dependencies: {
          "fake-ext": "1.0.0",
        },
        scripts: {
          test: "node --test test/app.test.mjs",
        },
      },
      null,
      2,
    ) + "\n",
  );
  put(
    r,
    "package-lock.json",
    JSON.stringify(
      {
        name: "f02-consumer",
        version: "1.0.0",
        lockfileVersion: 3,
        requires: true,
        packages: {
          "": {
            name: "f02-consumer",
            version: "1.0.0",
            dependencies: { "fake-ext": "1.0.0" },
          },
          "node_modules/fake-ext": {
            version: "1.0.0",
            dependencies: { "fake-sub": "1.0.0" },
          },
          "node_modules/fake-sub": { version: "1.0.0" },
        },
      },
      null,
      2,
    ) + "\n",
  );
  // Install external package + transitive dependency inside gitignored node_modules/
  put(
    r,
    "node_modules/fake-ext/package.json",
    JSON.stringify({
      name: "fake-ext",
      version: "1.0.0",
      type: "module",
      main: "./index.mjs",
      dependencies: { "fake-sub": "1.0.0" },
    }) + "\n",
  );
  put(
    r,
    "node_modules/fake-ext/index.mjs",
    "import { tag } from 'fake-sub';\nexport const wrap = (v) => tag(v);\n",
  );
  put(
    r,
    "node_modules/fake-sub/package.json",
    JSON.stringify({
      name: "fake-sub",
      version: "1.0.0",
      type: "module",
      main: "./index.mjs",
    }) + "\n",
  );
  put(
    r,
    "node_modules/fake-sub/index.mjs",
    "export const tag = (v) => `ok:${v}`;\n",
  );
  put(
    r,
    "src/app.mjs",
    "import { wrap } from 'fake-ext';\nexport const greet = (name) => wrap(name);\n",
  );
  put(
    r,
    "test/app.test.mjs",
    `import test from 'node:test';
import assert from 'node:assert/strict';
import { greet } from '../src/app.mjs';

test('greet uses external and transitive deps', () => {
  assert.equal(greet('vg'), 'ok:vg');
});
`,
  );
  r.commit();
  return r;
}

function installLocalShims(r: ReturnType<typeof repo>, cliPath: string) {
  // Expose the built verdictgate CLI in node_modules/.bin/verdictgate (POSIX shim for sh hook).
  const binDir = join(r.cwd, "node_modules", ".bin");
  mkdirSync(binDir, { recursive: true });
  const shim = `#!/bin/sh\nexec "${process.execPath.replaceAll("\\", "/")}" "${cliPath.replaceAll("\\", "/")}" "$@"\n`;
  writeFileSync(join(binDir, "verdictgate"), shim, { mode: 0o755 });
}

test("F02 matrix 1-2: worktree & CLI --staged PASS with external/transitive deps and intact node_modules", () => {
  const r = setupNodeConsumer();

  // Case 1: working tree check
  const wt = r.cli("check", "--strict", "--json");
  expect(wt.status).toBe(0);
  expect(JSON.parse(wt.stdout).status).toBe("PASS");

  // Case 2: staged change with matching lockfile & external + transitive dependency import
  put(
    r,
    "src/app.mjs",
    "import { wrap } from 'fake-ext';\nexport const greet = (name) => wrap(name.trim());\n",
  );
  r.git("add", "src/app.mjs");
  const staged = r.cli("check", "--staged", "--strict", "--json");
  expect(staged.status).toBe(0);
  const parsed = JSON.parse(staged.stdout);
  expect(parsed.status).toBe("PASS");
  expect(parsed.scope).toBe("staged");

  // Source node_modules remains intact and no temp vg-index-* dir leaks
  expect(existsSync(join(r.cwd, "node_modules", "fake-ext", "index.mjs"))).toBe(true);
  expect(existsSync(join(r.cwd, "node_modules", "fake-sub", "index.mjs"))).toBe(true);
  expect(readdirSync(r.root).filter((n) => n.startsWith("vg-index-"))).toEqual([]);
}, 30000);

test("F02 matrix 3: pre-commit.sh hook matches CLI --staged result for PASS and BLOCKED", () => {
  const r = setupNodeConsumer();
  const cliPath = resolve("dist/cli.js");
  installLocalShims(r, cliPath);

  const initRes = r.cli("init", "--hook");
  expect(initRes.status).toBe(0);
  const hookBody = readFileSync(join(r.cwd, ".git", "hooks", "pre-commit"), "utf8");
  expect(hookBody).toContain('node_modules/.bin/verdictgate');
  expect(hookBody).not.toContain("\r");

  // Stage valid change -> hook commits successfully (exit 0)
  put(
    r,
    "src/app.mjs",
    "import { wrap } from 'fake-ext';\nexport const greet = (name) => wrap(String(name));\n",
  );
  r.git("add", "src/app.mjs");
  const cliPass = r.cli("check", "--staged", "--strict", "--json");
  expect(cliPass.status).toBe(0);

  const commitPass = spawnSync(
    "git",
    [
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=test@example.org",
      "commit",
      "-m",
      "valid staged change",
    ],
    { cwd: r.cwd, encoding: "utf8" },
  );
  expect(commitPass.status).toBe(0);

  // Stage broken test expectation -> CLI and hook both block (exit 1)
  put(
    r,
    "src/app.mjs",
    "import { wrap } from 'fake-ext';\nexport const greet = () => wrap('broken');\n",
  );
  r.git("add", "src/app.mjs");
  const cliBlock = r.cli("check", "--staged", "--strict", "--json");
  expect(cliBlock.status).toBe(1);

  const commitBlock = spawnSync(
    "git",
    [
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=test@example.org",
      "commit",
      "-m",
      "broken staged change",
    ],
    { cwd: r.cwd, encoding: "utf8" },
  );
  expect(commitBlock.status).not.toBe(0);
}, 40000);

test("F02 matrix 4: unstaged working tree edits do not leak, dirty workspace symlink is rejected", () => {
  const r = setupNodeConsumer();

  // Stage a valid change, leave a broken change unstaged in working tree
  put(
    r,
    "src/app.mjs",
    "import { wrap } from 'fake-ext';\nexport const greet = (name) => wrap(name);\n// clean\n",
  );
  r.git("add", "src/app.mjs");
  put(r, "src/app.mjs", "SYNTAX ERROR {{{{ unstaged\n");

  const res = r.cli("check", "--staged", "--strict", "--json");
  expect(res.status).toBe(0);
  expect(JSON.parse(res.stdout).status).toBe("PASS");

  // Dirty local workspace package linked inside node_modules is rejected with exit 2
  put(r, "packages/shared/package.json", JSON.stringify({ name: "shared-ws", version: "1.0.0" }) + "\n");
  put(r, "packages/shared/index.mjs", "export const v = 1;\n");
  r.git("add", "packages/shared");
  r.git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=test@example.org",
    "commit",
    "-qm",
    "add shared",
  );
  symlinkSync(
    join(r.cwd, "packages", "shared"),
    join(r.cwd, "node_modules", "shared-ws"),
    process.platform === "win32" ? "junction" : "dir",
  );
  put(r, "packages/shared/index.mjs", "export const v = 2; // dirty unstaged\n");
  put(
    r,
    "src/app.mjs",
    "import { wrap } from 'fake-ext';\nexport const greet = (name) => wrap(name);\n// clean2\n",
  );
  r.git("add", "src/app.mjs");

  const dirtyWs = r.cli("check", "--staged", "--strict", "--json");
  expect(dirtyWs.status).toBe(2);
  const dirtyWsData = JSON.parse(dirtyWs.stdout);
  expect(dirtyWsData.status).toBe("ERROR");
  expect(dirtyWsData.note).toContain("packages/shared");
}, 30000);

test("F02 matrix 5: lockfile mismatch, missing node_modules, and runtime dep error return exit 2; relative import stays BLOCKED", () => {
  const r = setupNodeConsumer();

  // 5a: Lockfile mismatch between staged index and working tree -> ERROR exit 2
  const origLock = readFileSync(join(r.cwd, "package-lock.json"), "utf8");
  const changedLock = origLock.replace('"1.0.0"', '"1.0.1"');
  put(r, "package-lock.json", changedLock);
  r.git("add", "package-lock.json");
  put(r, "package-lock.json", origLock);

  const mismatch = r.cli("check", "--staged", "--strict", "--json");
  expect(mismatch.status).toBe(2);
  const mismatchData = JSON.parse(mismatch.stdout);
  expect(mismatchData.status).toBe("ERROR");
  expect(mismatchData.note).toMatch(/lockfile|package-lock\.json/i);

  // Restore lockfile match
  r.git("add", "package-lock.json");

  // 5b: Missing node_modules -> ERROR exit 2 without any auto network install
  rmSync(join(r.cwd, "node_modules"), { recursive: true, force: true });
  put(
    r,
    "src/app.mjs",
    "import { wrap } from 'fake-ext';\nexport const greet = (name) => wrap(name);\n// mod\n",
  );
  r.git("add", "src/app.mjs");

  const missingNm = r.cli("check", "--staged", "--strict", "--json");
  expect(missingNm.status).toBe(2);
  const missingNmData = JSON.parse(missingNm.stdout);
  expect(missingNmData.status).toBe("ERROR");
  expect(missingNmData.note).toMatch(/node_modules/i);

  // 5c: Runtime bare package import failure in snapshot -> ERROR exit 2 (INFRA:)
  const r2 = repo();
  put(r2, "package.json", JSON.stringify({ name: "bare-fail", type: "module", scripts: { test: "node --test a.test.mjs" } }) + "\n");
  put(r2, "a.test.mjs", "import 'totally-uninstalled-pkg-xyz';\n");
  r2.commit();
  put(r2, "a.test.mjs", "import 'totally-uninstalled-pkg-xyz';\n// staged\n");
  r2.git("add", "a.test.mjs");

  const bareRes = r2.cli("check", "--staged", "--strict", "--json");
  expect(bareRes.status).toBe(2);
  const bareData = JSON.parse(bareRes.stdout);
  expect(bareData.status).toBe("ERROR");
  expect(bareData.gates[0].error).toContain("INFRA:");
  expect(bareData.gates[0].error).toContain("totally-uninstalled-pkg-xyz");

  // 5d: Broken relative import in application code stays BLOCKED (exit 1), NOT INFRA error
  put(r2, "a.test.mjs", "import './does-not-exist.mjs';\n");
  r2.git("add", "a.test.mjs");
  const relRes = r2.cli("check", "--staged", "--strict", "--json");
  expect(relRes.status).toBe(1);
  const relData = JSON.parse(relRes.stdout);
  expect(relData.status).toBe("BLOCKED");
}, 40000);
