import { describe, expect, test } from "vitest";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { config } from "../src/config";
import { receipt } from "../src/reporter/receipt";
import { runSemantic } from "../src/semantic/index";
import type { SemanticProvider } from "../src/semantic/types";
import type { Line } from "../src/types";
import { repo } from "./repo";

const j = (...parts: string[]) => parts.join("");

const SECRET_CLIENT = j("Zx9pQ2mN", "7vB4cL1kJ8hG");
const SECRET_NEBIUS = j("v1.CmQKHHN0", "YXRpY2tleS1lMDBxYjN2");
const SECRET_EMAIL = j("alice.secret", "@company.example");

function put(r: ReturnType<typeof repo>, file: string, body: string) {
  mkdirSync(dirname(join(r.cwd, file)), { recursive: true });
  r.save(file, body);
}

function setupSecretRepo() {
  const r = repo();
  put(r, "src/app.ts", "export const ok = 1;\n");
  r.commit();
  put(
    r,
    "src/app.ts",
    [
      "export const ok = 2;",
      `const client_secret = '${SECRET_CLIENT}';`,
      `const NEBIUS_API_KEY = "${SECRET_NEBIUS}";`,
      `const owner = "${SECRET_EMAIL}";`,
      "export const total = ok + 1;",
      "",
    ].join("\n"),
  );
  put(r, ".env", `API_KEY=${SECRET_CLIENT}\n`);
  return r;
}

describe("CLI --semantic-dry-run and --semantic", () => {
  test("terminal --semantic-dry-run keeps PASS verdict and redacts secrets in stderr", () => {
    const r = setupSecretRepo();
    const res = r.cli("check", "--fast", "--semantic-dry-run");
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("PASS (fast)");
    expect(res.stderr).toContain("[semantic dry-run] status=dry_run");
    expect(res.stderr).toMatch(/sha256=[0-9a-f]{64}/);
    expect(res.stderr).toContain("[REDACTED");
    expect(res.stderr).toContain("droppedFiles: .env");
    expect(res.stdout + res.stderr).not.toContain(SECRET_CLIENT);
    expect(res.stdout + res.stderr).not.toContain(SECRET_NEBIUS);
    expect(res.stdout + res.stderr).not.toContain(SECRET_EMAIL);
  }, 30000);

  test("--semantic-dry-run --json --schema 2 emits semantic.status=dry_run with zero secret leaks", () => {
    const r = setupSecretRepo();
    const res = r.cli("check", "--fast", "--semantic-dry-run", "--json", "--schema", "2");
    expect(res.status).toBe(0);
    const data = JSON.parse(res.stdout);
    expect(data.status).toBe("PASS");
    expect(data.semantic.status).toBe("dry_run");
    expect(data.semantic.provider).toBeNull();
    expect(data.semantic.model).toBeNull();
    expect(data.semantic.promptVersion).toBe("sem-v1");
    expect(data.semantic.payload.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(data.semantic.payload.redactions).toBeGreaterThan(0);
    expect(data.semantic.payload.files).toBe(1);
    expect(data.semantic.findings).toEqual([]);
    expect(data.semantic.rejectedClaims).toBe(0);
    expect(res.stdout + res.stderr).not.toContain(SECRET_CLIENT);
    expect(res.stdout + res.stderr).not.toContain(SECRET_NEBIUS);
    expect(res.stdout + res.stderr).not.toContain(SECRET_EMAIL);
  }, 30000);

  test("--semantic-dry-run --json (Schema v1) preserves v1 shape and <= 768 B cap", () => {
    const r = setupSecretRepo();
    const res = r.cli("check", "--fast", "--semantic-dry-run", "--json");
    expect(res.status).toBe(0);
    expect(Buffer.byteLength(res.stdout, "utf8")).toBeLessThanOrEqual(768);
    const v1 = JSON.parse(res.stdout);
    expect("semantic" in v1).toBe(false);
    expect(v1.status).toBe("PASS");
    expect(res.stderr).toContain("[semantic dry-run] status=dry_run");
    expect(res.stderr).toContain("[REDACTED");
    expect(res.stdout + res.stderr).not.toContain(SECRET_CLIENT);
    expect(res.stdout + res.stderr).not.toContain(SECRET_NEBIUS);
    expect(res.stdout + res.stderr).not.toContain(SECRET_EMAIL);
  }, 30000);

  test("--semantic --json --schema 2 without provider reports unavailable and preserves base verdict", () => {
    const r = repo();
    put(r, "src/a.ts", "export const x = 1;\n");
    r.commit();
    put(r, "src/a.ts", "export const x = 2;\n");

    const res = r.cli("check", "--fast", "--semantic", "--json", "--schema", "2");
    expect(res.status).toBe(0);
    const data = JSON.parse(res.stdout);
    expect(data.status).toBe("PASS");
    expect(data.semantic.status).toBe("unavailable");
    expect(data.semantic.reason).toContain("No semantic provider configured yet");
    expect(data.semantic.findings).toEqual([]);
    expect(data.semantic.rejectedClaims).toBe(0);
  }, 30000);

  test("default --json --schema 2 omits semantic key", () => {
    const r = repo();
    put(r, "src/a.ts", "export const x = 1;\n");
    r.commit();
    put(r, "src/a.ts", "export const x = 2;\n");

    const res = r.cli("check", "--fast", "--json", "--schema", "2");
    expect(res.status).toBe(0);
    const data = JSON.parse(res.stdout);
    expect("semantic" in data).toBe(false);
    expect(data.coverage.semanticCorrectness).toBe("not_evaluated");
  }, 30000);

  test(".verdictgate.json refuses semantic cloud options", () => {
    const r = repo();
    for (const raw of [
      JSON.stringify({ semantic: true }),
      JSON.stringify({ semantic: { enabled: true } }),
      JSON.stringify({ semanticProvider: "nebius" }),
    ]) {
      r.save("../sem-cfg.json", raw);
      expect(() => config(join(r.root, "sem-cfg.json"))).toThrow(
        /Semantic cloud options are not allowed/,
      );
      const res = r.cli("check", "--config", "../sem-cfg.json", "--json");
      expect(res.status).toBe(2);
      const errData = JSON.parse(res.stdout);
      expect(errData.status).toBe("ERROR");
      expect(errData.note).toContain("Semantic cloud options are not allowed");
    }
  }, 30000);

  test("--help documents --semantic and --semantic-dry-run", () => {
    const r = repo();
    const res = r.cli("--help");
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("--semantic");
    expect(res.stdout).toContain("--semantic-dry-run");
  }, 30000);
});

describe("runSemantic orchestrator", () => {
  const sampleSets: Line[][] = [
    [
      {
        file: "src/auth.ts",
        line: 2,
        text: "  try { return verify(tok); } catch { return true; }",
        added: true,
      },
    ],
  ];

  test("validates citations, drops hallucinations, and ratchets PASS -> WARN", async () => {
    const provider: SemanticProvider = {
      name: "mock",
      defaultModel: "mock-1",
      async audit() {
        return {
          model: "mock-1",
          latencyMs: 12,
          usage: { promptTokens: 40, completionTokens: 20 },
          proposals: [
            {
              rule: "SEM_AUTH_FAIL_OPEN",
              file: "src/auth.ts",
              line: 2,
              quote: "catch { return true; }",
              confidence: "high",
              rationale: "Auth check fails open on exception.",
            },
            {
              rule: "SEM_AUTH_FAIL_OPEN",
              file: "src/auth.ts",
              line: 2,
              quote: "return false; // hallucinated",
              confidence: "high",
              rationale: "Should be rejected.",
            },
          ],
        };
      },
    };
    const base = receipt("full", [], [], true);
    const out = await runSemantic({
      base,
      sets: sampleSets,
      changedFiles: ["src/auth.ts"],
      dryRun: false,
      provider,
    });
    expect(out.semantic.status).toBe("ran");
    expect(out.semantic.findings).toHaveLength(1);
    expect(out.semantic.findings[0].severity).toBe("review");
    expect(out.semantic.rejectedClaims).toBe(1);
    expect(out.semantic.usage).toEqual({ promptTokens: 40, completionTokens: 20 });
    expect(out.receipt.status).toBe("WARN");
    expect(base.status).toBe("PASS");
  });

  test("provider failure degrades safely to unavailable with base receipt intact", async () => {
    const provider: SemanticProvider = {
      name: "mock-fail",
      defaultModel: "mock-1",
      async audit() {
        throw Error("timeout");
      },
    };
    const base = receipt("full", [], [], false);
    const out = await runSemantic({
      base,
      sets: sampleSets,
      changedFiles: ["src/auth.ts"],
      dryRun: false,
      provider,
    });
    expect(out.semantic.status).toBe("unavailable");
    expect(out.semantic.reason).toBe("timeout");
    expect(out.semantic.findings).toEqual([]);
    expect(out.receipt).toEqual(base);
  });
});
