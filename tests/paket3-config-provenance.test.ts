import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { fixture } from "./paket3-fixture";

const raw = '{\n  "timeoutMs": 1234\n}\n';
const digest = createHash("sha256").update(raw).digest("hex");

test("records raw external config bytes without its path and omits metadata from v1", () => {
  const repo = fixture();
  try {
    const file = join(repo.root, "external.json");
    writeFileSync(file, raw);
    const result = repo.check("--fast", "--schema", "2", "--config", file);
    expect(JSON.parse(result.stdout)).toMatchObject({ configSource: "external", configSha256: digest });
    expect(result.stdout).not.toContain("external.json");
    expect(repo.check("--fast", "--all-findings", "--config", file).stdout).not.toContain("configSha256");
    expect(JSON.parse(repo.check("--fast", "--schema", "2").stdout)).toMatchObject({
      configSource: "default",
      configSha256: null,
    });
  } finally {
    repo.close();
  }
});

test("hashes a trusted repo config and omits the hash when the config changes", () => {
  const repo = fixture({ ".verdictgate.json": raw });
  try {
    expect(JSON.parse(repo.check("--fast", "--schema", "2").stdout)).toMatchObject({
      configSource: "repo",
      configSha256: digest,
    });
    repo.write(".verdictgate.json", "{}");
    expect(JSON.parse(repo.check("--fast", "--schema", "2").stdout)).toMatchObject({
      configSource: "default",
      configSha256: null,
    });
  } finally {
    repo.close();
  }
});

type Repo = ReturnType<typeof fixture>;

function git(repo: Repo, ...args: string[]) {
  return execFileSync("git", args, { cwd: repo.cwd, encoding: "utf8" }).trim();
}

function addRevision(repo: Repo) {
  repo.write("README.md", "Second revision\n");
  git(repo, "add", "README.md");
  git(repo, "-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-qm", "second");
}

test.each(["HEAD", "HEAD~1"])("C1 ignores local config against %s", (base) => {
  const repo = fixture({ ".gitignore": ".verdictgate.json\n" });
  try {
    addRevision(repo);
    const ignored = JSON.stringify({ gates: [{ name: "ignored-probe", cmd: "node --version", category: "lint" }] });
    for (const config of [ignored, "{invalid"]) {
      repo.write(".verdictgate.json", config);
      for (const mode of [[], ["--fast"]]) {
        const control = repo.check("--schema", "2", ...mode);
        const result = repo.check("--schema", "2", "--base", base, ...mode);
        expect(JSON.parse(result.stdout)).toMatchObject({ configSource: "default", configSha256: null });
        expect(result.status).toBe(control.status);
        expect(result.stdout).not.toContain("ignored-probe");
      }
    }
  } finally {
    repo.close();
  }
}, 60000);

test.each(["external", "repo", "default"])("C2 preserves %s provenance across scopes", (source) => {
  const repo = fixture(source === "repo" ? { ".gitattributes": "*.json text eol=lf\n", ".verdictgate.json": raw } : {});
  try {
    addRevision(repo);
    const file = join(repo.root, "explicit-settings.json");
    writeFileSync(file, raw);
    const options = source === "external" ? ["--config", file] : [];
    for (const scope of [[], ["--staged"], ["--base", "HEAD"], ["--base", "HEAD~1"]]) {
      const result = repo.check("--schema", "2", "--fast", ...scope, ...options);
      expect(JSON.parse(result.stdout)).toMatchObject({
        configSource: source, configSha256: source === "default" ? null : digest,
      });
      expect(result.stdout).not.toContain("explicit-settings.json");
    }
  } finally {
    repo.close();
  }
}, 60000);

test("C2 requires a clean checkout for base execution", () => {
  const repo = fixture();
  try {
    repo.write("README.md", "dirty\n");
    const result = repo.check("--schema", "2", "--base", "HEAD");
    expect(result.status).toBe(2);
    expect(result.stdout + result.stderr).toContain("Clean working tree required");
  } finally {
    repo.close();
  }
});
