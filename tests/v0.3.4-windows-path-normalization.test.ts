import { test, expect } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { onTestFinished } from "vitest";
import {
  canonicalFsPath,
  isDirtyPath,
  prepareSnapshotDeps,
  relativePathIfInside,
} from "../src/git/snapshot-deps";
import { repo } from "./repo";

function put(base: string, file: string, body: string) {
  const full = join(base, file);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, body);
}

test("relativePathIfInside handles win32 drive casing, mixed slashes, extended prefix, and sibling traps", () => {
  expect(
    relativePathIfInside(
      "C:\\Users\\runneradmin\\repo",
      "c:/Users/RUNNERADMIN/repo/packages/shared",
      "win32",
    ),
  ).toBe("packages/shared");

  expect(
    relativePathIfInside(
      "\\\\?\\C:\\Users\\runneradmin\\repo\\",
      "c:\\Users\\runneradmin\\repo\\packages\\shared",
      "win32",
    ),
  ).toBe("packages/shared");

  expect(
    relativePathIfInside(
      "C:\\Users\\runneradmin\\repo",
      "C:\\Users\\runneradmin\\repo-other\\pkg",
      "win32",
    ),
  ).toBeNull();

  expect(
    relativePathIfInside("C:\\", "c:\\repo\\packages\\shared", "win32"),
  ).toBe("repo/packages/shared");

  expect(
    relativePathIfInside("/tmp/Repo", "/tmp/repo/packages/shared", "linux"),
  ).toBeNull();
  expect(
    relativePathIfInside("/tmp/repo", "/tmp/repo/packages/shared", "linux"),
  ).toBe("packages/shared");
  expect(
    relativePathIfInside("/tmp/repo", "/tmp/repo-other/pkg", "linux"),
  ).toBeNull();
});

test("isDirtyPath respects win32 case-insensitivity and posix case-sensitivity", () => {
  const dirty = new Set(["packages/shared/index.mjs"]);
  expect(isDirtyPath("Packages/Shared", dirty, "win32")).toBe(true);
  expect(isDirtyPath("Packages/Shared", dirty, "linux")).toBe(false);
  expect(isDirtyPath("packages/shared", dirty, "linux")).toBe(true);
  expect(isDirtyPath("packages/shared-other", dirty, "win32")).toBe(false);
});

test("scoped @acme/shared workspace junction with unstaged edit is rejected with exit 2", () => {
  const r = repo();
  put(r.cwd, ".gitignore", "node_modules/\n");
  put(
    r.cwd,
    "package.json",
    JSON.stringify({ name: "scoped-ws-consumer", version: "1.0.0", type: "module" }) + "\n",
  );
  put(
    r.cwd,
    "packages/shared/package.json",
    JSON.stringify({ name: "@acme/shared", version: "1.0.0" }) + "\n",
  );
  put(r.cwd, "packages/shared/index.mjs", "export const v = 1;\n");
  put(r.cwd, "src/index.mjs", "export const ok = true;\n");
  r.commit();

  mkdirSync(join(r.cwd, "node_modules", "@acme"), { recursive: true });
  symlinkSync(
    join(r.cwd, "packages", "shared"),
    join(r.cwd, "node_modules", "@acme", "shared"),
    process.platform === "win32" ? "junction" : "dir",
  );
  put(r.cwd, "packages/shared/index.mjs", "export const v = 2; // dirty\n");
  put(r.cwd, "src/index.mjs", "export const ok = true; // staged\n");
  r.git("add", "src/index.mjs");

  const res = r.cli("check", "--staged", "--strict", "--json");
  expect(res.status).toBe(2);
  const data = JSON.parse(res.stdout);
  expect(data.status).toBe("ERROR");
  expect(data.note.toLowerCase()).toContain("packages/shared");
}, 30000);

test("prepareSnapshotDeps detects DIRTY_WORKSPACE_LINK across aliased/8.3 short root paths", () => {
  const scratch = mkdtempSync(join(tmpdir(), "vg-shortpath-test-"));
  onTestFinished(() =>
    rmSync(scratch, { recursive: true, force: true, maxRetries: 5 }),
  );
  const repoDir = join(scratch, "long-repo-name");
  const snapDir = join(scratch, "snap");
  put(repoDir, "package.json", JSON.stringify({ name: "alias-test" }) + "\n");
  put(repoDir, "packages/shared/index.mjs", "export const v = 1;\n");
  put(snapDir, "package.json", JSON.stringify({ name: "alias-test" }) + "\n");
  mkdirSync(join(repoDir, "node_modules"), { recursive: true });

  const longShared = canonicalFsPath(join(repoDir, "packages", "shared"));
  symlinkSync(
    longShared,
    join(repoDir, "node_modules", "shared-ws"),
    process.platform === "win32" ? "junction" : "dir",
  );

  // Build alternate root representations (lowered drive letter + 8.3 short path on Windows).
  const rootAliases = [repoDir];
  if (process.platform === "win32") {
    const toggledDrive = repoDir.replace(/^[A-Za-z]:/, (d) =>
      d[0] === d[0].toUpperCase() ? d.toLowerCase() : d.toUpperCase(),
    );
    rootAliases.push(toggledDrive);
    try {
      const shortRes = spawnSync(
        "cmd.exe",
        ["/d", "/s", "/c", `for %I in ("${repoDir}") do @echo %~sI`],
        { encoding: "utf8", windowsVerbatimArguments: true },
      );
      const shortOut = (shortRes.stdout ?? "").trim();
      if (shortRes.status === 0 && shortOut && existsSync(shortOut))
        rootAliases.push(shortOut);
    } catch {
      // ignore if 8.3 short names are disabled on this volume
    }
  }

  const entries = "100644 abcdef 0\tpackage.json\0";
  const dirty = new Set(["packages/shared/index.mjs"]);
  for (const alias of rootAliases) {
    const state = prepareSnapshotDeps(alias, snapDir, entries, dirty);
    expect(state.issuesByDir.get("")?.code).toBe("DIRTY_WORKSPACE_LINK");
  }
});
