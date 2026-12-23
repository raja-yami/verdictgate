import { test, expect } from "vitest";
import { redact } from "../src/reporter/redact";
import { repo } from "./repo";
import { join } from "node:path";
import { homedir } from "node:os";
import { chmodSync, readdirSync, readFileSync, existsSync } from "node:fs";
test("credential formats", () => {
  for (const key of [
    "Bearer abc",
    "Basic abc",
    "password=abc",
    "secret=abc",
    "passwd=abc",
    "api_key=abc",
    "apiKey=abc",
    "--token=abc",
    "--token abc",
    "--password abc",
    "--password=abc",
    "token=abc",
    "sk-abcdefgh",
    "ghp_abc",
    "gho_abc",
    "github_pat_abc",
    "npm_abc",
    "AKIA1234567890123456",
  ]) {
    expect(redact(key)).toContain("[REDACTED]");
    expect(redact(key)).not.toMatch(/abc|1234567890123456/);
  }
  for (const sep of ["/", "\\"])
    expect(redact(homedir().replace(/[\\/]/g, sep) + sep + "file")).toBe(
      "~" + sep + "file",
    );
});
test("read-only existing file leaves no artifacts", () => {
  const r = repo();
  r.save("CLAUDE.md", "prior");
  const f = join(r.cwd, "CLAUDE.md");
  chmodSync(f, 0o444);
  try {
    const out = r.cli("init", "--all", "--hook");
    expect(out.status).toBe(2);
    expect(out.stdout + out.stderr).not.toContain("rollback failures");
    expect(readFileSync(f, "utf8")).toBe("prior");
    expect(readdirSync(r.cwd).sort()).toEqual([".git", "CLAUDE.md"]);
    expect(existsSync(join(r.cwd, ".git/hooks/pre-commit"))).toBe(false);
  } finally {
    chmodSync(f, 0o644);
  }
});
test("scope and limit including newline, 24 findings", () => {
  const r = repo();
  r.save("data.txt", "hi");
  r.commit();
  const head = r.git("rev-parse", "HEAD").slice(0, 7);
  for (const [status, body] of [
    ["PASS", ""],
    ["WARN", "// TODO"],
    ["BLOCKED", "// TODO\n" + "it.skip('界')\n".repeat(23)],
    ["ERROR", ""],
  ]) {
    r.save("a.ts", body);
    const out = r.cli(
      "check",
      "--fast",
      "--json",
      ...(status === "ERROR" ? ["--no-exec"] : []),
    );
    const obj = JSON.parse(out.stdout);
    expect(Buffer.byteLength(out.stdout)).toBeLessThanOrEqual(768);
    expect(obj).toMatchObject({
      status,
      scope: "worktree",
      schemaVersion: 1,
      findings: expect.any(Array),
      gates: expect.any(Array),
      summary: expect.any(Object),
      omitted: expect.any(Number),
    });
    expect(obj.head).toBe(head);
    if (status === "BLOCKED") {
      expect(obj.omitted + obj.findings.length).toBe(24);
      expect(obj.findings[0].severity).toBe("block");
    }
  }
  expect(r.check("--fast", "--base", "HEAD").scope).toBe("base");
  expect(r.check("--fast", "--staged").scope).toBe("staged");
}, 30000);
test("all template files ship with LF", () => {
  for (const name of readdirSync("templates"))
    expect(readFileSync(join("templates", name), "utf8")).not.toContain("\r");
});
