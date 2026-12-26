import { test, expect, onTestFinished } from "vitest";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  captureFingerprint,
  isIgnoredForFreshness,
  parsePorcelainZ,
  safeGit,
} from "../src/git/freshness";
import { repo } from "./repo";

function put(base: string, file: string, body: string | Buffer) {
  const full = join(base, file);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, body);
}

test("F05/N02: invalid GIT_DIR fails closed (unverifiable, gitFailures > 0)", () => {
  const scratch = mkdtempSync(join(tmpdir(), "vg-f05-gitdir-"));
  onTestFinished(() =>
    rmSync(scratch, { recursive: true, force: true, maxRetries: 5 }),
  );
  const prevCwd = process.cwd();
  const prevGitDir = process.env.GIT_DIR;
  process.chdir(scratch);
  process.env.GIT_DIR = join(scratch, "does-not-exist-gitdir");
  try {
    const fp = captureFingerprint();
    expect(fp.ok).toBe(false);
    expect(fp.digest).toBeNull();
    expect(fp.gitFailures).toBeGreaterThan(0);
    expect(fp.reason).toBeTruthy();
  } finally {
    if (prevGitDir === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = prevGitDir;
    process.chdir(prevCwd);
  }
});

test("F05/N02: valid before + corrupted .git/HEAD during gate produces EVIDENCE_UNVERIFIABLE", () => {
  const r = repo();
  put(
    r.cwd,
    "corrupt.cjs",
    "const fs = require('node:fs'); fs.writeFileSync('.git/HEAD', 'corrupted\\n'); console.log('TAP version 13\\nok 1 - ok\\n1..1');\n",
  );
  put(
    r.cwd,
    ".verdictgate.json",
    JSON.stringify({
      gates: [
        {
          name: "unit",
          cmd: "node corrupt.cjs",
          category: "test",
          reportFormat: "tap",
        },
      ],
    }),
  );
  r.commit();

  const res = r.cli("check", "--json", "--schema", "2");
  expect(res.status).toBe(0);
  const data = JSON.parse(res.stdout);
  expect(data.status).toBe("WARN");
  expect(data.evidenceFresh).toBe(false);
  expect(data.evidence.status).toBe("unverifiable");
  expect(data.evidence.method).toBe("worktree-fingerprint");
  expect(data.evidence.fingerprint.before).toMatch(/^[a-f0-9]{64}$/);
  expect(data.evidence.fingerprint.after).toBeNull();
  expect(data.evidence.fingerprint.gitFailures).toBeGreaterThan(0);
  expect(data.findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        rule: "EVIDENCE_UNVERIFIABLE",
        severity: "warn",
        origin: "env",
      }),
    ]),
  );

  // Restore HEAD and re-verify --strict promotes EVIDENCE_UNVERIFIABLE to BLOCKED (exit 1)
  const r2 = repo();
  put(
    r2.cwd,
    "corrupt.cjs",
    "const fs = require('node:fs'); fs.writeFileSync('.git/HEAD', 'corrupted\\n'); console.log('TAP version 13\\nok 1 - ok\\n1..1');\n",
  );
  put(
    r2.cwd,
    ".verdictgate.json",
    JSON.stringify({
      gates: [
        {
          name: "unit",
          cmd: "node corrupt.cjs",
          category: "test",
          reportFormat: "tap",
        },
      ],
    }),
  );
  r2.commit();
  const strictRes = r2.cli("check", "--strict", "--json", "--schema", "2");
  expect(strictRes.status).toBe(1);
  const strictData = JSON.parse(strictRes.stdout);
  expect(strictData.status).toBe("BLOCKED");
  expect(strictData.evidenceFresh).toBe(false);
  expect(strictData.evidence.status).toBe("unverifiable");
}, 30000);

test("F05/N02: overflow, maxFileBytes budget, and unreadable file return read/git failures", () => {
  const r = repo();
  put(r.cwd, "a.ts", "export const a = 1;\n");
  r.commit();
  put(r.cwd, "big.bin", Buffer.alloc(4096, 65));

  const prevCwd = process.cwd();
  process.chdir(r.cwd);
  try {
    // Overflow via tiny maxBuffer (inside the dirty fixture repo, independent of outer repo state)
    const ov = safeGit(["status", "--porcelain=v1", "-z"], { maxBuffer: 1 });
    expect(ov.ok).toBe(false);
    if (!ov.ok) expect(ov.reason).toBe("overflow");

    const ovFp = captureFingerprint([], { maxBuffer: 1 });
    expect(ovFp.ok).toBe(false);
    expect(ovFp.gitFailures).toBeGreaterThan(0);

    // Budget exceeded -> readFailures > 0
    const budgetFp = captureFingerprint([], { maxFileBytes: 1024 });
    expect(budgetFp.ok).toBe(false);
    expect(budgetFp.readFailures).toBeGreaterThan(0);
    expect(budgetFp.digest).toBeNull();

    // Unreadable file (chmod 0o000 on POSIX)
    if (process.platform !== "win32") {
      put(r.cwd, "secret.txt", "locked");
      chmodSync(join(r.cwd, "secret.txt"), 0o000);
      try {
        const permFp = captureFingerprint();
        expect(permFp.ok).toBe(false);
        expect(permFp.readFailures).toBeGreaterThan(0);
      } finally {
        chmodSync(join(r.cwd, "secret.txt"), 0o644);
      }
    }
  } finally {
    process.chdir(prevCwd);
  }
});

test("F05/N02: parsePorcelainZ handles filenames containing '->' and cache ignores apply only to untracked files", () => {
  const raw =
    " M src/a->b.ts\0" +
    "R  new->name.ts\0old->name.ts\0" +
    "?? coverage/lcov.info\0";
  const parsed = parsePorcelainZ(raw);
  expect(parsed).toEqual([
    { xy: " M", path: "src/a->b.ts" },
    { xy: "R ", path: "new->name.ts", orig: "old->name.ts" },
    { xy: "??", path: "coverage/lcov.info" },
  ]);

  expect(isIgnoredForFreshness("coverage/lcov.info", "??", new Set())).toBe(
    true,
  );
  expect(
    isIgnoredForFreshness("tests/coverage/helper.ts", " M", new Set()),
  ).toBe(false);
  expect(isIgnoredForFreshness("src/coverage/util.ts", "??", new Set())).toBe(
    false,
  );

  // On POSIX, verify actual file containing '->' hashes cleanly
  if (process.platform !== "win32") {
    const r = repo();
    put(r.cwd, "a->b.ts", "export const x = 1;\n");
    r.commit();
    put(r.cwd, "a->b.ts", "export const x = 2;\n");
    const prev = process.cwd();
    process.chdir(r.cwd);
    try {
      const fp1 = captureFingerprint();
      expect(fp1.ok).toBe(true);
      put(r.cwd, "a->b.ts", "export const x = 3;\n");
      const fp2 = captureFingerprint();
      expect(fp2.ok).toBe(true);
      expect(fp1.digest).not.toBe(fp2.digest);
    } finally {
      process.chdir(prev);
    }
  }
});

test("F05/N02: tracked file under tests/coverage/ mutated during gate triggers STALE_EVIDENCE while untracked coverage/ is ignored", () => {
  const r = repo();
  put(r.cwd, "tests/coverage/helper.ts", "export const h = 1;\n");
  put(
    r.cwd,
    "run.cjs",
    "const fs = require('node:fs');\n" +
      "fs.mkdirSync('coverage', { recursive: true });\n" +
      "fs.writeFileSync('coverage/lcov.info', 'TN:\\n');\n" +
      "if (process.env.MUTATE_TRACKED) fs.writeFileSync('tests/coverage/helper.ts', 'export const h = 2;\\n');\n" +
      "console.log('TAP version 13\\nok 1 - ok\\n1..1');\n",
  );
  put(
    r.cwd,
    ".verdictgate.json",
    JSON.stringify({
      gates: [
        {
          name: "unit",
          cmd: "node run.cjs",
          category: "test",
          reportFormat: "tap",
        },
      ],
    }),
  );
  r.commit();

  // Untracked coverage/lcov.info stays ignored -> PASS + verified
  const cleanRes = r.cli("check", "--json", "--schema", "2");
  expect(cleanRes.status).toBe(0);
  const cleanData = JSON.parse(cleanRes.stdout);
  expect(cleanData.status).toBe("PASS");
  expect(cleanData.evidenceFresh).toBe(true);
  expect(cleanData.evidence.status).toBe("verified");
  expect(cleanData.evidence.fingerprint.ignored).toBeGreaterThanOrEqual(1);

  // Mutating tracked tests/coverage/helper.ts triggers STALE_EVIDENCE
  const prevEnv = process.env.MUTATE_TRACKED;
  process.env.MUTATE_TRACKED = "1";
  try {
    const staleRes = r.cli("check", "--json", "--schema", "2");
    expect(staleRes.status).toBe(1);
    const staleData = JSON.parse(staleRes.stdout);
    expect(staleData.status).toBe("BLOCKED");
    expect(staleData.evidenceFresh).toBe(false);
    expect(staleData.evidence.status).toBe("stale");
    expect(staleData.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ rule: "STALE_EVIDENCE", severity: "block" }),
      ]),
    );
  } finally {
    if (prevEnv === undefined) delete process.env.MUTATE_TRACKED;
    else process.env.MUTATE_TRACKED = prevEnv;
  }
}, 30000);

test("F05/N02: files > 4 MiB use streaming SHA-256 even when mtimeMs is unchanged", () => {
  const r = repo();
  const bigPath = join(r.cwd, "large.bin");
  const size = 4 * 1024 * 1024 + 128 * 1024;
  const buf = Buffer.alloc(size, 0x41);
  put(r.cwd, "large.bin", buf);
  const origStat = statSync(bigPath);

  const prev = process.cwd();
  process.chdir(r.cwd);
  try {
    const fp1 = captureFingerprint();
    expect(fp1.ok).toBe(true);

    // Flip one byte past the 4 MiB mark and restore exact mtime/atime
    buf[size - 10] = 0x42;
    writeFileSync(bigPath, buf);
    utimesSync(bigPath, origStat.atime, origStat.mtime);

    const fp2 = captureFingerprint();
    expect(fp2.ok).toBe(true);
    expect(fp1.digest).not.toBe(fp2.digest);
  } finally {
    process.chdir(prev);
  }
});

test("F05: unborn repo, --fast, --no-exec, empty diff, and --staged limits", () => {
  // Unborn repo (no commits yet)
  const unborn = repo();
  put(
    unborn.cwd,
    "package.json",
    JSON.stringify({
      name: "unborn",
      scripts: {
        test: "node -e \"console.log('TAP version 13\\nok 1 - a\\n1..1')\"",
      },
    }) + "\n",
  );
  const unbornRes = unborn.cli("check", "--json", "--schema", "2");
  expect(unbornRes.status).toBe(0);
  const unbornData = JSON.parse(unbornRes.stdout);
  expect(unbornData.evidenceFresh).toBe(true);
  expect(unbornData.evidence.status).toBe("verified");
  expect(unbornData.evidence.method).toBe("worktree-fingerprint");
  expect(unbornData.evidence.fingerprint.gitFailures).toBe(0);

  // --fast / --no-exec -> not_applicable (static-only)
  const r = repo();
  put(r.cwd, ".gitignore", "node_modules/\n");
  put(
    r.cwd,
    "package.json",
    JSON.stringify({
      name: "modes",
      scripts: {
        test: "node -e \"console.log('TAP version 13\\nok 1 - a\\n1..1')\"",
      },
    }) + "\n",
  );
  put(r.cwd, "node_modules/dep/index.js", "export const ok = true;\n");
  put(r.cwd, "src.ts", "export const x = 1;\n");
  r.commit();

  for (const modeFlag of ["--fast", "--no-exec"]) {
    const mRes = r.cli("check", modeFlag, "--json", "--schema", "2");
    expect(mRes.status).toBe(0);
    const mData = JSON.parse(mRes.stdout);
    expect(mData.evidence.status).toBe("not_applicable");
    expect(mData.evidence.method).toBe("static-only");
    expect(mData.evidence.reason).toBeTruthy();
  }

  // Empty diff (--staged clean) -> not_applicable (none)
  const emptyRes = r.cli("check", "--staged", "--json", "--schema", "2");
  expect(emptyRes.status).toBe(0);
  const emptyData = JSON.parse(emptyRes.stdout);
  expect(emptyData.evidence.status).toBe("not_applicable");
  expect(emptyData.evidence.method).toBe("none");
  expect(emptyData.evidence.reason).toBeTruthy();

  // --staged with linked node_modules -> verified + staged-snapshot + limits
  put(r.cwd, "src.ts", "export const x = 2;\n");
  r.git("add", "src.ts");
  const stagedRes = r.cli("check", "--staged", "--json", "--schema", "2");
  expect(stagedRes.status).toBe(0);
  const stagedData = JSON.parse(stagedRes.stdout);
  expect(stagedData.evidenceFresh).toBe(true);
  expect(stagedData.evidence.status).toBe("verified");
  expect(stagedData.evidence.method).toBe("staged-snapshot");
  expect(stagedData.evidence.fingerprint).toBeNull();
  expect(stagedData.evidence.limits).toContain("node_modules linked read-write");
}, 30000);
