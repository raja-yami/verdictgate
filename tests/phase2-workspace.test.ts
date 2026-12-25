import { test, expect } from "vitest";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { repo } from "./repo";
import { config } from "../src/config";

function put(r: ReturnType<typeof repo>, file: string, body: string) {
  const full = join(r.cwd, file);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, body);
}

test("packages: ['*'] marks all changed subpackages verified with one gate run", () => {
  const r = repo();
  put(
    r,
    "package.json",
    JSON.stringify({
      name: "mono",
      scripts: {
        test: "node -e \"console.log('# tests 2\\n# pass 2')\"",
      },
    }),
  );
  put(r, "apps/a/package.json", JSON.stringify({ name: "a", main: "index.js" }));
  put(r, "apps/a/index.js", "export const a = 1;\n");
  put(r, "apps/b/package.json", JSON.stringify({ name: "b", main: "index.js" }));
  put(r, "apps/b/index.js", "export const b = 1;\n");
  put(
    r,
    ".verdictgate.json",
    JSON.stringify({
      gates: [
        {
          name: "workspace:test",
          cwd: ".",
          cmd: "npm test",
          category: "test",
          packages: ["*"],
        },
      ],
    }),
  );
  r.commit();
  put(r, "apps/a/index.js", "export const a = 2;\n");
  put(r, "apps/b/index.js", "export const b = 2;\n");

  const res = r.cli("check", "--json", "--report-full", "../audit.json");
  expect(res.status).toBe(0);
  const audit = JSON.parse(readFileSync(join(r.root, "audit.json"), "utf8"));
  expect(audit.gates).toHaveLength(1);
  expect(audit.coverage.changedPackages).toEqual(["apps/a", "apps/b"]);
  expect(audit.coverage.verifiedPackages).toEqual(["apps/a", "apps/b"]);
  expect(audit.coverage.unverifiedPackages).toEqual([]);
  expect(audit.coverage.complete).toBe(true);
}, 30000);

test("requiredGates blocks when a required category is missing", () => {
  const r = repo();
  put(
    r,
    ".verdictgate.json",
    JSON.stringify({
      gates: [
        {
          name: "unit",
          cwd: ".",
          cmd: "node -e \"console.log('# tests 1\\n# pass 1')\"",
          category: "test",
          packages: ["*"],
        },
      ],
      requiredGates: ["typecheck", "test"],
    }),
  );
  put(r, "app.ts", "export const v = 1;\n");
  r.commit();
  put(r, "app.ts", "export const v = 2;\n");

  const res = r.check("--all-findings");
  expect(res.exit).toBe(1);
  expect(res.status).toBe("BLOCKED");
  expect(res.findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ rule: "REQUIRED_GATE_MISSING", severity: "block" }),
    ]),
  );
}, 30000);

test("cwd path traversal and invalid gate config are rejected with exit 2", () => {
  const r = repo();
  for (const badCwd of ["../../etc", "../outside", "/abs/path"]) {
    put(
      r,
      "../bad-gate.json",
      JSON.stringify({
        gates: [{ name: "bad", cwd: badCwd, cmd: "echo ok", category: "custom" }],
      }),
    );
    expect(() => config(join(r.root, "bad-gate.json"))).toThrow();
    expect(r.check("--config", "../bad-gate.json")).toMatchObject({
      status: "ERROR",
      exit: 2,
    });
  }
}, 30000);

test("modifying gates[] in diff triggers VERDICTGATE_TAMPERED and CONFIG_WEAKENED", () => {
  const r = repo();
  put(
    r,
    ".verdictgate.json",
    JSON.stringify({
      gates: [
        {
          name: "test",
          cwd: ".",
          cmd: "node -e \"console.log('# tests 1\\n# pass 1')\"",
          category: "test",
        },
      ],
    }),
  );
  r.commit();
  put(r, ".verdictgate.json", JSON.stringify({ gates: [] }));
  const res = r.check("--fast");
  expect(res.status).toBe("BLOCKED");
  const rules = res.findings.map((f: { rule: string }) => f.rule);
  expect(rules).toContain("VERDICTGATE_TAMPERED");
  expect(rules).toContain("CONFIG_WEAKENED");
}, 30000);

test("paths filter skips unrelated gate and staged snapshot maps cwd cleanly", () => {
  const r = repo();
  put(
    r,
    "apps/web/run.cjs",
    "console.log('# tests 1\\n# pass 1');\n",
  );
  put(
    r,
    "apps/api/run.cjs",
    "console.log('# tests 1\\n# pass 1');\n",
  );
  put(
    r,
    ".verdictgate.json",
    JSON.stringify({
      gates: [
        {
          name: "web:test",
          cwd: "apps/web",
          cmd: "node run.cjs",
          category: "test",
          packages: ["apps/web"],
          paths: ["apps/web/**"],
        },
        {
          name: "api:test",
          cwd: "apps/api",
          cmd: "node run.cjs",
          category: "test",
          packages: ["apps/api"],
          paths: ["apps/api/**"],
        },
      ],
    }),
  );
  r.commit();
  put(r, "apps/web/page.ts", "export const p = 1;\n");
  r.git("add", "apps/web/page.ts");

  const res = r.cli("check", "--staged", "--json", "--report-full", "../staged.json");
  expect(res.status).toBe(0);
  const audit = JSON.parse(readFileSync(join(r.root, "staged.json"), "utf8"));
  expect(audit.gates.map((g: { name: string }) => g.name)).toEqual(["web:test"]);
  expect(audit.coverage.complete).toBe(true);
}, 30000);
