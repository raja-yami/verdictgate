import { test, expect } from "vitest";
import { repo } from "./repo";
import { readFileSync } from "node:fs";
import { join } from "node:path";
test("nine blockers and audit metadata", () => {
  const r = repo();
  r.save("a.ts", "export {}");
  r.commit();
  const sha = r.git("rev-parse", "HEAD");
  r.save("a.ts", "it.skip('bad')\n".repeat(9));
  r.commit();
  const args = ["check", "--fast", "--json", "--base", sha];
  const out = r.cli(...args, "--report-full", "../audit.json");
  expect(out.status).toBe(1);
  expect(Buffer.byteLength(out.stdout)).toBeLessThanOrEqual(768);
  expect(JSON.parse(out.stdout).omitted).toBeGreaterThan(0);
  const full = JSON.parse(readFileSync(join(r.root, "audit.json"), "utf8"));
  expect(full).toMatchObject({
    omitted: 0,
    summary: { blockers: 9 },
    baseSha: sha,
    headSha: r.git("rev-parse", "HEAD"),
    schemaVersion: 1,
    verdictgateVersion: JSON.parse(readFileSync("package.json", "utf8"))
      .version,
    configSource: "default",
    scope: "base",
    strict: false,
    mode: "fast",
    diffSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    os: { platform: process.platform, arch: process.arch },
    runtime: process.version,
    coverage: {
      semanticCorrectness: "not_evaluated",
      notEvaluated: ["lint", "typecheck", "test"],
    },
  });
  expect(full.findings).toHaveLength(9);
  expect(
    JSON.parse(r.cli(...args, "--all-findings").stdout).findings,
  ).toHaveLength(9);
}, 30000);
test("staged PASS and private log", () => {
  const r = repo();
  r.save(
    "runner.cjs",
    'process.stdout.write("private data\\nTests: 2 passed, 2 total")',
  );
  r.commit();
  r.save("feature.ts", "export const ok = 1;\n");
  r.git("add", "feature.ts");
  r.save("../cfg", JSON.stringify({ testCommand: "node runner.cjs" }));
  const tree = r.git("write-tree");
  const out = r.cli(
    "check",
    "--staged",
    "--config",
    "../cfg",
    "--report-full=../audit",
  );
  expect(out.status).toBe(0);
  for (const word of [
    "PASS",
    "Scope: staged",
    tree,
    "2 tests",
    "Not evaluated",
  ])
    expect(out.stdout).toContain(word);
  const raw = readFileSync(join(r.root, "audit"), "utf8");
  expect(raw).not.toContain("private data");
  expect(JSON.parse(raw)).toMatchObject({
    configSource: "external",
    treeSha: tree,
    gates: [{ cmd: "node runner.cjs", testsPassed: 2, error: null }],
  });
}, 30000);
