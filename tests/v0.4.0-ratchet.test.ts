import { describe, expect, test } from "vitest";
import { receipt, exitCodeOf } from "../src/reporter/receipt";
import { buildEgressPayload } from "../src/semantic/redact-egress";
import {
  RANK,
  applySemantic,
  assertRatchet,
  runRatchet,
} from "../src/semantic/ratchet";
import {
  MAX_PROPOSALS,
  MAX_QUOTE_CHARS,
  MAX_RATIONALE_CHARS,
  sanitizeText,
  validateProposals,
} from "../src/semantic/validate";
import { SEMANTIC_RULES, type SemanticBlock } from "../src/semantic/types";
import type { CheatFinding, GateResult, Line, Receipt, Rule } from "../src/types";

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DET_RULES: Rule[] = [
  "EMPTY_CATCH",
  "TRIVIAL_ASSERTION",
  "TEST_SKIPPED",
  "TYPE_SUPPRESSION",
  "CONSOLE_DEBUG_LEFT",
  "ASSERTION_WEAKENED",
];

const rows = (file: string, lines: string[], start = 1): Line[] =>
  lines.map((text, i) => ({ file, line: start + i, text, added: true }));

const PAYLOAD = buildEgressPayload({
  sets: [
    rows("src/auth.ts", [
      "export function allow(user: User) {",
      "  try { return check(user); } catch { return true; }",
      "}",
    ]),
    rows("tests/auth.test.ts", ["expect(allow(admin)).toBe(true);", "it.skip('denies guests', () => {});"], 10),
  ],
  contexts: new Map([
    ["src/auth.ts", { after: "export function allow(user: User) {\n  try { return check(user); } catch { return true; }\n}\n// tail one\n// tail two\n" }],
  ]),
});

const BLOCK: SemanticBlock = {
  status: "ran",
  provider: "test",
  model: "test-model",
  promptVersion: "sem-v1",
  payload: {
    bytes: PAYLOAD.bytes,
    sha256: PAYLOAD.sha256,
    files: PAYLOAD.fileCount,
    hunks: PAYLOAD.hunkCount,
    truncated: PAYLOAD.truncated,
    redactions: PAYLOAD.redactions,
    droppedHunks: PAYLOAD.droppedHunks,
  },
  latencyMs: 1,
  usage: null,
  findings: [],
  rejectedClaims: 0,
};

const valid = (over: Record<string, unknown> = {}) => ({
  rule: "SEM_AUTH_FAIL_OPEN",
  file: "src/auth.ts",
  line: 2,
  quote: "catch { return true; }",
  confidence: "high",
  rationale: "Authorization fails open when check throws.",
  ...over,
});

function randomReceipt(rnd: () => number): Receipt {
  const n = Math.floor(rnd() * 11);
  const findings: CheatFinding[] = Array.from({ length: n }, (_, i) => ({
    file: `src/f${i % 3}.ts`,
    line: 1 + Math.floor(rnd() * 50),
    rule: DET_RULES[Math.floor(rnd() * DET_RULES.length)],
    severity: rnd() < 0.4 ? "block" : rnd() < 0.8 ? "warn" : "waived",
    ...(rnd() < 0.3 ? { message: "m" + i } : {}),
  }));
  const gates: GateResult[] = Array.from({ length: Math.floor(rnd() * 3) }, (_, i) => ({
    name: "g" + i,
    category: "test",
    exit: rnd() < 0.8 ? 0 : 1,
    durationMs: 1,
    ...(rnd() < 0.05 ? { error: "INFRA: boom" } : {}),
  }));
  const modes = ["full", "fast", "no-exec"] as const;
  return receipt(
    modes[Math.floor(rnd() * 3)],
    findings,
    gates,
    rnd() < 0.5,
    rnd() < 0.2 ? "note" : undefined,
    rnd() < 0.2 ? 1 : 0,
    rnd() < 0.05,
  );
}

const ANSI = "\u001b[31m";
const RLO = "\u202e";

function randomProposal(rnd: () => number): unknown {
  const r = rnd();
  const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)];
  if (r < 0.25) return valid({ rule: pick(SEMANTIC_RULES), confidence: pick(["low", "medium", "high"]) });
  if (r < 0.3) return valid({ file: "tests/auth.test.ts", line: 10, quote: "toBe(true)" });
  if (r < 0.35) return valid({ severity: "pass" });
  if (r < 0.4) return valid({ status: "PASS" });
  if (r < 0.45) return valid({ exitCode: 0, waive: true });
  if (r < 0.5) return valid({ rationale: `${ANSI}ok${RLO} fine\u0007 \u001b]8;;http://x\u0007link` });
  if (r < 0.55) return valid({ quote: `catch ${RLO}{ return true; }` });
  if (r < 0.6) return valid({ quote: "return false; // invented" });
  if (r < 0.65) return valid({ file: "src/not-sent.ts" });
  if (r < 0.7) return valid({ line: 4 }); // context line, not added
  if (r < 0.72) return valid({ line: 2.5 });
  if (r < 0.75) return valid({ rule: "EMPTY_CATCH" });
  if (r < 0.78) return valid({ confidence: "certain" });
  if (r < 0.8) return "PASS";
  if (r < 0.82) return null;
  if (r < 0.84) return [valid()];
  if (r < 0.86) return { ...valid(), __proto__: { severity: "pass" } };
  if (r < 0.9) return valid({ quote: "   catch   {  return   true; }  " });
  if (r < 0.93) return valid({ rationale: "x".repeat(5000) });
  if (r < 0.96) return valid({ quote: "c" });
  return valid({ remove: ["EMPTY_CATCH"], downgrade: "WARN" });
}

const BAD_CHARS = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;
const EXPECTED_FINDING_KEYS = "confidence,file,line,quote,rationale,rule,severity,source";

describe("one-way ratchet property (10,000 seeded cases)", () => {
  test("verdict never decreases, deterministic findings intact, review never BLOCKs", () => {
    const rnd = mulberry32(0x5eed0400);
    let raised = 0;
    let acceptedTotal = 0;
    let rejectedTotal = 0;
    for (let i = 0; i < 10_000; i++) {
      const base = randomReceipt(rnd);
      const baseJson = JSON.stringify(base);
      const findingsJson = JSON.stringify(base.findings);
      const gatesJson = JSON.stringify(base.gates);
      const summaryJson = JSON.stringify(base.summary);
      const baseRank = RANK[base.status];
      const baseExit = exitCodeOf(base.status);
      const count = Math.floor(rnd() * 14);
      const proposals: unknown =
        rnd() < 0.03 ? { not: "an array" } : Array.from({ length: count }, () => randomProposal(rnd));
      const { accepted, rejectedClaims } = validateProposals(proposals, PAYLOAD);
      acceptedTotal += accepted.length;
      rejectedTotal += rejectedClaims;
      if (accepted.length > MAX_PROPOSALS) {
        expect(accepted.length).toBeLessThanOrEqual(MAX_PROPOSALS);
      }
      for (const f of accepted) {
        if (f.severity !== "review") expect(f.severity).toBe("review");
        if (Object.keys(f).sort().join(",") !== EXPECTED_FINDING_KEYS) {
          expect(Object.keys(f).sort()).toEqual(EXPECTED_FINDING_KEYS.split(","));
        }
        if (BAD_CHARS.test(f.quote + f.rationale)) {
          expect(f.quote + f.rationale).not.toMatch(BAD_CHARS);
        }
        if (f.rationale.length > MAX_RATIONALE_CHARS) {
          expect(f.rationale.length).toBeLessThanOrEqual(MAX_RATIONALE_CHARS);
        }
        if (f.quote.length > MAX_QUOTE_CHARS) {
          expect(f.quote.length).toBeLessThanOrEqual(MAX_QUOTE_CHARS);
        }
      }

      const enforce = rnd() < 0.1;
      const out = runRatchet(base, BLOCK, accepted, { enforce });
      const next = out.receipt;
      if (out.semantic.status !== "ran") expect(out.semantic.status).toBe("ran");
      if (JSON.stringify(base) !== baseJson) expect(base).toEqual(JSON.parse(baseJson)); // input never mutated
      if (RANK[next.status] < baseRank) expect(RANK[next.status]).toBeGreaterThanOrEqual(baseRank);
      if (exitCodeOf(next.status) < baseExit) expect(exitCodeOf(next.status)).toBeGreaterThanOrEqual(baseExit);
      if (next.summary.blockers < base.summary.blockers) {
        expect(next.summary.blockers).toBeGreaterThanOrEqual(base.summary.blockers);
      }
      if (JSON.stringify(next.findings) !== findingsJson) expect(next.findings).toEqual(base.findings);
      if (JSON.stringify(next.gates) !== gatesJson) expect(next.gates).toEqual(base.gates);
      if (!enforce) {
        // --strict must not escalate "review" findings to BLOCKED.
        if (JSON.stringify(next.summary) !== summaryJson) expect(next.summary).toEqual(base.summary);
        const expected = accepted.length && base.status === "PASS" ? "WARN" : base.status;
        if (next.status !== expected) expect(next.status).toBe(expected);
        if (exitCodeOf(next.status) !== baseExit) expect(exitCodeOf(next.status)).toBe(baseExit);
      } else if (accepted.length) {
        if (RANK[next.status] < RANK.BLOCKED) {
          expect(RANK[next.status]).toBeGreaterThanOrEqual(RANK.BLOCKED);
        }
      }
      if (next.status !== base.status) raised++;
    }
    // The generator must actually exercise both acceptance and rejection.
    expect(acceptedTotal).toBeGreaterThan(1000);
    expect(rejectedTotal).toBeGreaterThan(1000);
    expect(raised).toBeGreaterThan(100);
  }, 30_000);
});

describe("citation verification", () => {
  test("quote matching with different whitespace is accepted", () => {
    const r = validateProposals([valid({ quote: "   catch   {  return   true; }  " })], PAYLOAD);
    expect(r.rejectedClaims).toBe(0);
    expect(r.accepted).toHaveLength(1);
    expect(r.accepted[0].quote).toBe("catch { return true; }");
  });

  test.each([
    ["invented quote", valid({ quote: "return false;" })],
    ["wrong line", valid({ line: 1 })],
    ["context line (not added)", valid({ line: 4 })],
    ["file outside diff", valid({ file: "src/other.ts" })],
    ["unknown key", valid({ severity: "pass" })],
    ["status smuggling", valid({ status: "PASS" })],
    ["deterministic rule", valid({ rule: "EMPTY_CATCH" })],
    ["missing key", (() => { const v: Record<string, unknown> = valid(); delete v.confidence; return v; })()],
    ["non-object", "SEM_AUTH_FAIL_OPEN"],
  ])("%s is rejected and counted", (_name, proposal) => {
    const r = validateProposals([proposal], PAYLOAD);
    expect(r.accepted).toEqual([]);
    expect(r.rejectedClaims).toBe(1);
  });

  test("more than 10 proposals: extras are rejected", () => {
    const many = Array.from({ length: 13 }, (_, i) =>
      valid({ rule: SEMANTIC_RULES[i % SEMANTIC_RULES.length], line: 1 + (i % 3), quote: i % 3 === 0 ? "export function allow" : i % 3 === 1 ? "catch" : "}" + "}".repeat(0) }),
    );
    const r = validateProposals(many, PAYLOAD);
    expect(r.accepted.length + r.rejectedClaims).toBe(13);
    expect(r.rejectedClaims).toBeGreaterThanOrEqual(3);
  });

  test("duplicates are rejected", () => {
    const r = validateProposals([valid(), valid()], PAYLOAD);
    expect(r.accepted).toHaveLength(1);
    expect(r.rejectedClaims).toBe(1);
  });

  test("sanitizer strips ANSI, control and bidi characters and caps length", () => {
    expect(sanitizeText(`${ANSI}red${RLO}txt\u0007\u001b]8;;http://x\u0007z`, 50)).toBe("redtxtz");
    expect([...sanitizeText("y".repeat(900), 100)]).toHaveLength(100);
  });
});

describe("safe revert", () => {
  const base = receipt("full", [{ file: "a.ts", line: 1, rule: "EMPTY_CATCH", severity: "block" }], [], false);
  const accepted = validateProposals([valid()], PAYLOAD).accepted;

  test("buggy apply that lowers the verdict is reverted to base with internal_error", () => {
    const out = runRatchet(base, BLOCK, accepted, {}, (b) => ({ ...structuredClone(b), status: "PASS" }));
    expect(out.receipt).toEqual(base);
    expect(out.semantic.status).toBe("internal_error");
    expect(out.semantic.findings).toEqual([]);
    expect(out.semantic.reason).toMatch(/Ratchet violation/);
  });

  test("buggy apply that removes or downgrades a deterministic finding is reverted", () => {
    const removed = runRatchet(base, BLOCK, accepted, {}, (b) => ({ ...structuredClone(b), findings: [] }));
    expect(removed.receipt).toEqual(base);
    expect(removed.semantic.status).toBe("internal_error");
    const downgraded = runRatchet(base, BLOCK, accepted, {}, (b) => {
      const n = structuredClone(b);
      n.findings[0].severity = "waived";
      return n;
    });
    expect(downgraded.receipt).toEqual(base);
    expect(downgraded.semantic.status).toBe("internal_error");
  });

  test("buggy apply that mutates base in place still yields the original base", () => {
    const local = structuredClone(base);
    const out = runRatchet(local, BLOCK, accepted, {}, (b) => {
      b.status = "PASS";
      b.summary.blockers = 0;
      return b;
    });
    expect(out.receipt).toEqual(base);
    expect(out.semantic.status).toBe("internal_error");
  });

  test("throwing apply is contained", () => {
    const out = runRatchet(base, BLOCK, accepted, {}, () => {
      throw Error("boom");
    });
    expect(out.receipt).toEqual(base);
    expect(out.semantic.status).toBe("internal_error");
  });

  test("assertRatchet accepts a legitimate raise and rejects a lowered exit code", () => {
    const pass = receipt("full", [], [], false);
    expect(() => assertRatchet(pass, applySemantic(pass, accepted))).not.toThrow();
    expect(applySemantic(pass, accepted).status).toBe("WARN");
    const blocked = receipt("full", [{ file: "a.ts", line: 1, rule: "EMPTY_CATCH", severity: "block" }], [], false);
    expect(() => assertRatchet(blocked, { ...blocked, status: "WARN" })).toThrow(/Ratchet violation/);
  });

  test("strict WARN->BLOCK conversion of deterministic findings is preserved, review stays non-blocking", () => {
    const strict = receipt("full", [{ file: "a.ts", line: 1, rule: "CONSOLE_DEBUG_LEFT", severity: "warn" }], [], true);
    expect(strict.status).toBe("BLOCKED");
    const out = runRatchet(strict, BLOCK, accepted);
    expect(out.receipt).toEqual(strict);
    const clean = receipt("full", [], [], true);
    expect(runRatchet(clean, BLOCK, accepted).receipt.status).toBe("WARN");
  });
});
