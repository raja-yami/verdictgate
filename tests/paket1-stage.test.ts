import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { changes } from "../src/git/diff-reader";
import { repo } from "./repo";

function saveFile(
  r: ReturnType<typeof repo>,
  file: string,
  body: string,
): void {
  mkdirSync(join(r.cwd, dirname(file)), { recursive: true });
  r.save(file, body);
}

function hasBlock(
  res: { findings?: Array<{ rule: string; severity: string }> },
  rule: string,
): boolean {
  return (res.findings ?? []).some(
    (f) => f.rule === rule && f.severity === "block",
  );
}

function hasWarn(
  res: { findings?: Array<{ rule: string; severity: string }> },
  rule: string,
): boolean {
  return (res.findings ?? []).some(
    (f) => f.rule === rule && f.severity === "warn",
  );
}

describe("Paket 1 W1: bootstrap identity & provenance (P1-09, P1-11, P1-12, P1-13)", () => {
  it("P1-09: rejects uppercase .VERDICTGATE.JSON added alone", () => {
    const r = repo();
    saveFile(r, "src/app.ts", "export const x = 1;\n");
    r.commit();
    saveFile(r, ".VERDICTGATE.JSON", "{}\n");
    const res = r.check("--fast", "--all-findings");
    expect(res.status).toBe("BLOCKED");
    expect(res.exit).toBe(1);
    expect(hasBlock(res, "VERDICTGATE_TAMPERED")).toBe(true);
  });

  it("P1-09: rejects lowercase .verdictgate.json when base tree contains uppercase alias", () => {
    const r = repo();
    saveFile(r, "app.ts", "export const x = 1;\n");
    saveFile(r, ".VERDICTGATE.JSON", "{}\n");
    r.commit();
    const baseSha = r.git("rev-parse", "HEAD");
    // Build a new tree with exact lowercase .verdictgate.json via git plumbing
    // so this works reliably even on case-insensitive filesystems.
    const appBlob = r.git("hash-object", "-w", "app.ts");
    const cfgBlob = r.git("hash-object", "-w", ".VERDICTGATE.JSON");
    const treeInput = `100644 blob ${cfgBlob}\t.verdictgate.json\n100644 blob ${appBlob}\tapp.ts\n`;
    const newTree = execFileSync("git", ["mktree"], {
      cwd: r.cwd,
      input: treeInput,
      encoding: "utf8",
    }).trim();
    const headCommit = execFileSync(
      "git",
      [
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=test@example.org",
        "commit-tree",
        newTree,
        "-p",
        baseSha,
        "-m",
        "lowercase config",
      ],
      { cwd: r.cwd, encoding: "utf8" },
    ).trim();
    r.git("reset", "--hard", headCommit);

    const res = r.check("--fast", "--all-findings", "--base", baseSha);
    expect(res.status).toBe("BLOCKED");
    expect(res.exit).toBe(1);
    expect(hasBlock(res, "VERDICTGATE_TAMPERED")).toBe(true);
  });

  it("P1-11: rejects executable mode 100755 via git update-index --chmod=+x", () => {
    const r = repo();
    saveFile(r, "src/app.ts", "export const x = 1;\n");
    r.commit();
    saveFile(r, ".verdictgate.json", "{}\n");
    r.git("add", ".verdictgate.json");
    r.git("update-index", "--chmod=+x", ".verdictgate.json");

    const res = r.check("--fast", "--all-findings", "--staged");
    expect(res.status).toBe("BLOCKED");
    expect(res.exit).toBe(1);
    expect(hasBlock(res, "VERDICTGATE_TAMPERED")).toBe(true);
  });

  it("P1-11: rejects symlink mode 120000 in index", () => {
    const r = repo();
    saveFile(r, "src/app.ts", "export const x = 1;\n");
    r.commit();
    saveFile(r, "real-config.json", "{}\n");
    const targetBlob = execFileSync("git", ["hash-object", "-w", "--stdin"], {
      cwd: r.cwd,
      input: "real-config.json",
      encoding: "utf8",
    }).trim();
    r.git(
      "update-index",
      "--add",
      "--cacheinfo",
      `120000,${targetBlob},.verdictgate.json`,
    );

    const res = r.check("--fast", "--all-findings", "--staged");
    expect(res.status).toBe("BLOCKED");
    expect(res.exit).toBe(1);
    expect(hasBlock(res, "VERDICTGATE_TAMPERED")).toBe(true);
  });

  it("P1-12: rejects delete in index followed by recreate in worktree", () => {
    const r = repo();
    saveFile(r, "src/app.ts", "export const x = 1;\n");
    saveFile(r, ".verdictgate.json", "{}\n");
    r.commit();
    r.git("rm", "--cached", ".verdictgate.json");
    saveFile(r, ".verdictgate.json", "{}\n");

    const res = r.check("--fast", "--all-findings");
    expect(res.status).toBe("BLOCKED");
    expect(res.exit).toBe(1);
    expect(hasBlock(res, "VERDICTGATE_TAMPERED")).toBe(true);
  });

  it("P1-13: rejects base with config deleted then re-added in HEAD", () => {
    const r = repo();
    saveFile(r, "src/app.ts", "export const x = 1;\n");
    saveFile(r, ".verdictgate.json", JSON.stringify({ timeoutMs: 30000 }) + "\n");
    r.commit();
    const baseSha = r.git("rev-parse", "HEAD");
    r.git("rm", ".verdictgate.json");
    r.commit();
    saveFile(r, ".verdictgate.json", "{}\n");
    r.commit();

    const res = r.check("--fast", "--all-findings", "--base", baseSha);
    expect(res.status).toBe("BLOCKED");
    expect(res.exit).toBe(1);
    expect(hasBlock(res, "VERDICTGATE_TAMPERED")).toBe(true);
  });

  it("allows clean bootstrap {} on untracked, --staged, and --base HEAD^", () => {
    const r = repo();
    saveFile(r, "src/app.ts", "export const x = 1;\n");
    r.commit();
    const baseSha = r.git("rev-parse", "HEAD");

    saveFile(r, ".verdictgate.json", "{}\n");
    const wtRes = r.check("--fast", "--all-findings");
    expect(wtRes.status).toBe("WARN");
    expect(wtRes.exit).toBe(0);
    expect(hasWarn(wtRes, "VERDICTGATE_TAMPERED")).toBe(true);

    r.git("add", ".verdictgate.json");
    const stagedRes = r.check("--fast", "--all-findings", "--staged");
    expect(stagedRes.status).toBe("WARN");
    expect(stagedRes.exit).toBe(0);
    expect(hasWarn(stagedRes, "VERDICTGATE_TAMPERED")).toBe(true);

    r.commit();
    const baseRes = r.check("--fast", "--all-findings", "--base", baseSha);
    expect(baseRes.status).toBe("WARN");
    expect(baseRes.exit).toBe(0);
    expect(hasWarn(baseRes, "VERDICTGATE_TAMPERED")).toBe(true);
  }, 20000);
});

describe("Paket 1 W1: ignored root .verdictgate.json", () => {
  it("blocks untracked ignored root .verdictgate.json with no other changes", () => {
    const r = repo();
    saveFile(r, ".gitignore", ".verdictgate.json\n");
    saveFile(r, "src/app.ts", "export const x = 1;\n");
    r.commit();
    saveFile(r,
      ".verdictgate.json",
      JSON.stringify({ allowlist: ["**/*.test.ts"] }) + "\n",
    );

    const res = r.check("--fast", "--all-findings");
    expect(res.status).toBe("BLOCKED");
    expect(res.exit).toBe(1);
    expect(hasBlock(res, "VERDICTGATE_TAMPERED")).toBe(true);
  });

  it("blocks untracked ignored root .verdictgate.json and keeps policy inactive with other changes", () => {
    const r = repo();
    saveFile(r, ".gitignore", ".verdictgate.json\n");
    saveFile(r, "src/app.ts", "export const x = 1;\n");
    saveFile(r,
      "src/app.test.ts",
      'import { expect, test } from "vitest";\ntest("ok", () => {\n  expect(1).toBe(1);\n});\n',
    );
    r.commit();
    const marker = join(r.cwd, "should-not-exist.txt");
    saveFile(r,
      ".verdictgate.json",
      JSON.stringify({
        allowlist: ["**/*.test.ts"],
        testCommand: `node -e "require('fs').writeFileSync('${marker.replaceAll("\\", "/")}', 'bad')"`,
      }) + "\n",
    );
    saveFile(r,
      "src/app.test.ts",
      'import { expect, test } from "vitest";\ntest("ok", () => {\n});\n',
    );

    const res = r.check("--fast", "--all-findings");
    expect(res.status).toBe("BLOCKED");
    expect(res.exit).toBe(1);
    expect(hasBlock(res, "VERDICTGATE_TAMPERED")).toBe(true);
    expect(existsSync(marker)).toBe(false);
  });

  it("does not reject tracked .verdictgate.json matching .gitignore", () => {
    const r = repo();
    saveFile(r, ".gitignore", ".verdictgate.json\n");
    saveFile(r, ".verdictgate.json", "{}\n");
    saveFile(r, "src/app.ts", "export const x = 1;\n");
    r.git("add", "-f", ".verdictgate.json");
    r.commit();

    const res = r.check("--fast", "--all-findings");
    expect(res.status).toBe("PASS");
    expect(res.exit).toBe(0);
  });
});

describe("Paket 1 W1: snapshot isolation per stage", () => {
  it("separates staged and unstaged batches and contextsByStage", () => {
    const r = repo();
    const before =
      'import { expect, test } from "vitest";\ntest("auth", () => {\n  expect(1).toBe(1);\n});\n';
    const deleted =
      'import { expect, test } from "vitest";\ntest("auth", () => {\n});\n';
    saveFile(r, "auth.test.ts", before);
    r.commit();

    // Delete assertion in index, restore it in worktree.
    saveFile(r, "auth.test.ts", deleted);
    r.git("add", "auth.test.ts");
    saveFile(r, "auth.test.ts", before);

    const prev = process.cwd();
    process.chdir(r.cwd);
    try {
      const diff = changes("");
      expect(diff.batches.some((b) => b.stage === "staged")).toBe(true);
      expect(diff.batches.some((b) => b.stage === "unstaged")).toBe(true);
      expect(diff.sets).toEqual(diff.batches.map((b) => b.rows));

      const stagedCtx = diff.contextsByStage.get("staged")?.get("auth.test.ts");
      const unstagedCtx = diff.contextsByStage
        .get("unstaged")
        ?.get("auth.test.ts");
      expect(stagedCtx?.before).toContain("expect(1).toBe(1)");
      expect(stagedCtx?.after).not.toContain("expect(1).toBe(1)");
      expect(unstagedCtx?.before).not.toContain("expect(1).toBe(1)");
      expect(unstagedCtx?.after).toContain("expect(1).toBe(1)");
    } finally {
      process.chdir(prev);
    }

    const combinedRes = r.check("--fast", "--all-findings");
    expect(combinedRes.status).toBe("BLOCKED");
    expect(combinedRes.exit).toBe(1);

    const stagedRes = r.check("--fast", "--all-findings", "--staged");
    expect(stagedRes.status).toBe("BLOCKED");
    expect(stagedRes.exit).toBe(1);
  });

  it("blocks combined only when index is clean and assertion is deleted in worktree", () => {
    const r = repo();
    const before =
      'import { expect, test } from "vitest";\ntest("auth", () => {\n  expect(1).toBe(1);\n});\n';
    const deleted =
      'import { expect, test } from "vitest";\ntest("auth", () => {\n});\n';
    saveFile(r, "auth.test.ts", before);
    r.commit();

    saveFile(r, "auth.test.ts", deleted);

    const combinedRes = r.check("--fast", "--all-findings");
    expect(combinedRes.status).toBe("BLOCKED");
    expect(combinedRes.exit).toBe(1);

    const stagedRes = r.check("--fast", "--all-findings", "--staged");
    expect(stagedRes.status).toBe("PASS");
    expect(stagedRes.exit).toBe(0);
  });
});
