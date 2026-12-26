import { test, expect, onTestFinished } from "vitest";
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
import { dirname, join } from "node:path";
import {
  cleanupSnapshotLinks,
  hasRemainingSymlink,
  prepareSnapshotDeps,
  removeRemainingSymlinksUnder,
} from "../src/git/snapshot-deps";
import { snapshot, validateAndParseSnapshotSymlinks } from "../src/git/scope";
import { repo } from "./repo";

function put(base: string, file: string, body: string) {
  const full = join(base, file);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, body);
}

test("N05: fault injection on 2nd link records and cleans up 1st link while keeping source intact", () => {
  const scratch = mkdtempSync(join(tmpdir(), "vg-n05-"));
  onTestFinished(() =>
    rmSync(scratch, { recursive: true, force: true, maxRetries: 5 }),
  );
  const srcRepo = join(scratch, "repo");
  const workDir = join(scratch, "work");
  put(srcRepo, "package.json", JSON.stringify({ name: "root" }) + "\n");
  put(srcRepo, "node_modules/pkg-a/index.js", "export const a = 1;\n");
  put(srcRepo, "apps/web/package.json", JSON.stringify({ name: "web" }) + "\n");
  put(srcRepo, "apps/web/node_modules/pkg-b/index.js", "export const b = 2;\n");
  put(workDir, "package.json", JSON.stringify({ name: "root" }) + "\n");
  put(workDir, "apps/web/package.json", JSON.stringify({ name: "web" }) + "\n");

  const entries =
    "100644 111111 0\tpackage.json\0" +
    "100644 222222 0\tapps/web/package.json\0";

  const createdLinks: string[] = [];
  let calls = 0;
  const failingLink: typeof symlinkSync = (target, path, type) => {
    calls++;
    if (calls === 2) {
      throw Error("Simulated link failure on 2nd link");
    }
    symlinkSync(target, path, type);
  };

  expect(() =>
    prepareSnapshotDeps(
      srcRepo,
      workDir,
      entries,
      new Set(),
      createdLinks,
      failingLink,
    ),
  ).toThrow("Simulated link failure on 2nd link");

  // 1st link MUST already be recorded incrementally in caller's createdLinks
  expect(createdLinks).toHaveLength(1);
  expect(lstatSync(createdLinks[0]).isSymbolicLink()).toBe(true);
  expect(hasRemainingSymlink(workDir)).toBe(true);

  cleanupSnapshotLinks(createdLinks);
  expect(existsSync(createdLinks[0])).toBe(false);
  expect(hasRemainingSymlink(workDir)).toBe(false);

  // Original source node_modules files must remain completely intact
  expect(readFileSync(join(srcRepo, "node_modules/pkg-a/index.js"), "utf8")).toBe(
    "export const a = 1;\n",
  );
  expect(
    readFileSync(join(srcRepo, "apps/web/node_modules/pkg-b/index.js"), "utf8"),
  ).toBe("export const b = 2;\n");

  // Verify removeRemainingSymlinksUnder strips even untracked nested symlinks
  const extraLink = join(workDir, "apps/web/extra-nm");
  symlinkSync(
    join(srcRepo, "apps/web/node_modules"),
    extraLink,
    process.platform === "win32" ? "junction" : "dir",
  );
  expect(hasRemainingSymlink(workDir)).toBe(true);
  removeRemainingSymlinksUnder(workDir);
  expect(hasRemainingSymlink(workDir)).toBe(false);
  expect(existsSync(join(srcRepo, "apps/web/node_modules/pkg-b/index.js"))).toBe(
    true,
  );
});

test("N04: mutation of linked node_modules during --staged gate returns ERROR (exit 2) with INFRA", () => {
  const r = repo();
  put(r.cwd, ".gitignore", "node_modules/\n");
  put(
    r.cwd,
    "package.json",
    JSON.stringify({
      name: "n04-test",
      type: "module",
      scripts: {
        test: "node run.mjs",
      },
    }) + "\n",
  );
  put(
    r.cwd,
    "node_modules/orig-dep/index.js",
    "export const ok = true;\n",
  );
  put(
    r.cwd,
    "run.mjs",
    `import fs from 'node:fs';
fs.mkdirSync('node_modules/mutated-by-gate', { recursive: true });
fs.writeFileSync('node_modules/mutated-by-gate/index.js', 'bad');
console.log('TAP version 13\\nok 1 - test ran\\n1..1');
`,
  );
  put(r.cwd, "app.mjs", "export const v = 1;\n");
  r.commit();

  put(r.cwd, "app.mjs", "export const v = 2;\n");
  r.git("add", "app.mjs");

  const res = r.cli("check", "--staged", "--strict", "--json");
  expect(res.status).toBe(2);
  const data = JSON.parse(res.stdout);
  expect(data.status).toBe("ERROR");
  expect(data.note).toContain("INFRA:");
  expect(data.note).toContain("node_modules");
}, 30000);

test("N07: internal tracked symlink CLAUDE.md -> AGENTS.md passes --staged, escaping symlink rejected exit 2", () => {
  // Unit validation for chains, relative internal, absolute, and escaping targets
  const blobs: Record<string, string> = {
    sha1: "AGENTS.md",
    sha2: "../outside.txt",
    sha3: "/etc/passwd",
  };
  expect(
    validateAndParseSnapshotSymlinks(
      "120000 sha1 0\tCLAUDE.md\0",
      (s) => blobs[s],
    ),
  ).toEqual([
    { linkPath: "CLAUDE.md", target: "AGENTS.md", resolvedRel: "AGENTS.md" },
  ]);
  expect(() =>
    validateAndParseSnapshotSymlinks(
      "120000 sha2 0\tevil-link\0",
      (s) => blobs[s],
    ),
  ).toThrow(/evil-link/);
  expect(() =>
    validateAndParseSnapshotSymlinks(
      "120000 sha3 0\tabs-link\0",
      (s) => blobs[s],
    ),
  ).toThrow(/abs-link/);

  // End-to-end --staged with internal tracked symlink CLAUDE.md -> AGENTS.md
  const r = repo();
  put(r.cwd, "AGENTS.md", "# Repo guidelines\n");
  put(
    r.cwd,
    "package.json",
    JSON.stringify({
      name: "n07-test",
      scripts: {
        test: "node -e \"console.log('TAP version 13\\nok 1 - ok\\n1..1')\"",
      },
    }) + "\n",
  );
  put(r.cwd, "src.mjs", "export const x = 1;\n");
  r.commit();

  const targetFile = join(r.root, "target-internal.txt");
  writeFileSync(targetFile, "AGENTS.md");
  const blobSha = r.git("hash-object", "-w", targetFile).trim();
  r.git("update-index", "--add", "--cacheinfo", `120000,${blobSha},CLAUDE.md`);
  put(r.cwd, "src.mjs", "export const x = 2;\n");
  r.git("add", "src.mjs");

  const okRes = r.cli("check", "--staged", "--strict", "--json");
  expect(okRes.status).toBe(0);
  expect(JSON.parse(okRes.stdout).status).toBe("PASS");

  // Now stage an escaping symlink evil-link -> ../outside.txt
  const escapeFile = join(r.root, "target-escape.txt");
  writeFileSync(escapeFile, "../outside.txt");
  const escapeSha = r.git("hash-object", "-w", escapeFile).trim();
  r.git("update-index", "--add", "--cacheinfo", `120000,${escapeSha},evil-link`);

  const badRes = r.cli("check", "--staged", "--strict", "--json");
  expect(badRes.status).toBe(2);
  const badData = JSON.parse(badRes.stdout);
  expect(badData.status).toBe("ERROR");
  expect(badData.note).toContain("evil-link");
}, 30000);

test("N17: snapshot does not leak SIGINT or SIGTERM listeners", async () => {
  const r = repo();
  put(r.cwd, "a.ts", "export const a = 1;\n");
  r.commit();
  const prevCwd = process.cwd();
  const sigIntBefore = process.listenerCount("SIGINT");
  const sigTermBefore = process.listenerCount("SIGTERM");

  process.chdir(r.cwd);
  try {
    const tree = r.git("write-tree").trim();
    await snapshot(tree, async () => "ok");
    await expect(
      snapshot(tree, async () => {
        throw Error("boom");
      }),
    ).rejects.toThrow("boom");
  } finally {
    process.chdir(prevCwd);
  }

  expect(process.listenerCount("SIGINT")).toBe(sigIntBefore);
  expect(process.listenerCount("SIGTERM")).toBe(sigTermBefore);
}, 30000);
