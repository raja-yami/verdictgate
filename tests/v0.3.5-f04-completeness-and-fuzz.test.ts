import { test, expect } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { json } from "../src/reporter/json-reporter";
import { receipt } from "../src/reporter/receipt";
import {
  computeCompleteness,
  type ComputeCompletenessInput,
} from "../src/reporter/schema-v2";
import type { CheatFinding, GateResult, IncompleteReason } from "../src/types";
import { repo } from "./repo";

function put(r: ReturnType<typeof repo>, file: string, body: string) {
  const full = join(r.cwd, file);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, body);
}

const V1_ALLOWED_KEYS = new Set([
  "schemaVersion",
  "scope",
  "head",
  "strict",
  "incomplete",
  "skipped",
  "report",
  "status",
  "mode",
  "summary",
  "findings",
  "gates",
  "omitted",
  "note",
]);

test("F04: computeCompleteness covers every incompleteReason and optionalNotEvaluated rule", () => {
  const base: ComputeCompletenessInput = {
    mode: "full",
    executionSkipped: false,
    executedCategories: ["test"],
    missingRequiredGates: [],
    unverifiedPackages: [],
    filesSkipped: 0,
    submodulesDetected: [],
    parseConfidence: "structural",
    evidenceStatus: "verified",
  };

  // Optional lint/typecheck not required -> complete: true
  const ok = computeCompleteness(base);
  expect(ok.complete).toBe(true);
  expect(ok.completeness.requiredSource).toBe("default");
  expect(ok.completeness.requiredCategories).toEqual(["test"]);
  expect(ok.completeness.optionalNotEvaluated).toEqual(["lint", "typecheck"]);
  expect(ok.completeness.incompleteReasons).toEqual([]);

  const cases: Array<[Partial<typeof base>, IncompleteReason]> = [
    [
      {
        requiredGatesConfig: ["typecheck", "test"],
        missingRequiredGates: ["typecheck"],
      },
      "required_gate_missing",
    ],
    [{ unverifiedPackages: ["apps/web"] }, "package_unverified"],
    [{ filesSkipped: 1 }, "files_skipped"],
    [{ submodulesDetected: ["vendor/sub"] }, "submodules_detected"],
    [{ parseConfidence: "heuristic" }, "heuristic_parse"],
    [{ mode: "fast", executionSkipped: true }, "execution_skipped"],
    [{ evidenceStatus: "unverifiable" }, "evidence_unverifiable"],
  ];

  for (const [override, expectedReason] of cases) {
    const res = computeCompleteness({ ...base, ...override });
    expect(res.complete).toBe(false);
    expect(res.completeness.incompleteReasons).toContain(expectedReason);
  }
});

test("F04: big.ts skipped, --fast, and empty diff set complete=false and v1 incomplete=true; summary.notComputed reported", () => {
  const r = repo();
  put(
    r,
    "run.cjs",
    "process.stdout.write('TAP version 13\\nok 1 - alpha\\n1..1\\n');\n",
  );
  put(
    r,
    ".verdictgate.json",
    JSON.stringify({
      gates: [
        {
          name: "unit",
          cmd: "node run.cjs",
          category: "test",
          reportFormat: "tap",
          packages: ["*"],
        },
      ],
    }),
  );
  put(r, "src.ts", "export const a = 1;\n");
  r.commit();

  // Oversized file big.ts (1.2 MiB) -> files_skipped -> complete: false & v1 incomplete: true
  put(r, "big.ts", "export const x = '" + "a".repeat(1200000) + "';\n");
  const bigV2Res = r.cli("check", "--json", "--schema", "2");
  expect(bigV2Res.status).toBe(0);
  const bigV2 = JSON.parse(bigV2Res.stdout);
  expect(bigV2.summary.preExistingWarnings).toBe(0);
  expect(bigV2.summary.notComputed).toEqual(["preExistingWarnings"]);
  expect(bigV2.coverage.complete).toBe(false);
  expect(bigV2.coverage.scanner.filesSkipped).toBeGreaterThanOrEqual(1);
  expect(bigV2.coverage.completeness.incompleteReasons).toContain(
    "files_skipped",
  );

  const bigV1Res = r.cli("check", "--json");
  expect(bigV1Res.status).toBe(0);
  const bigV1 = JSON.parse(bigV1Res.stdout);
  expect(bigV1.incomplete).toBe(true);
  expect(Buffer.byteLength(bigV1Res.stdout, "utf8")).toBeLessThanOrEqual(768);

  // --fast -> execution_skipped -> complete: false & v1 incomplete: true
  const fastV2 = JSON.parse(r.cli("check", "--fast", "--json", "--schema", "2").stdout);
  expect(fastV2.coverage.complete).toBe(false);
  expect(fastV2.coverage.completeness.incompleteReasons).toContain(
    "execution_skipped",
  );
  const fastV1 = JSON.parse(r.cli("check", "--fast", "--json").stdout);
  expect(fastV1.incomplete).toBe(true);

  // Empty diff omits "scanner" from coverage.evaluated
  const emptyV2 = JSON.parse(
    r.cli("check", "--staged", "--json", "--schema", "2").stdout,
  );
  expect(emptyV2.coverage.evaluated).toEqual([]);
  expect(emptyV2.coverage.scanner.filesScanned).toBe(0);
  expect(emptyV2.coverage.complete).toBe(false);
  expect(emptyV2.summary.notComputed).toEqual(["preExistingWarnings"]);
}, 40000);

test("N03: deterministic 2,500-case fuzz test guarantees JSON v1 is valid, <= 768 B, and has 0 U+FFFD", () => {
  // Mulberry32 deterministic PRNG
  let seed = 0x5f3759df;
  const rand = () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min: number, max: number) =>
    min + Math.floor(rand() * (max - min + 1));

  const alphabet = [
    "a",
    "Z",
    "/",
    ".",
    "-",
    "_",
    " ",
    '"',
    "\\",
    "\0",
    "\n",
    "\u202e",
    "\u200b",
    "\u754c",
    "\u{1f680}",
    "\u{1f4a5}",
    "\ud800", // lone high surrogate
    "\udc00", // lone low surrogate
    "\ufffd", // explicit replacement char
  ];
  const randomString = (len: number) => {
    let s = "";
    for (let i = 0; i < len; i++) {
      s += alphabet[Math.floor(rand() * alphabet.length)];
    }
    return s;
  };

  const modes: Array<"full" | "fast" | "no-exec"> = ["full", "fast", "no-exec"];
  const scopes: Array<"worktree" | "staged" | "base"> = [
    "worktree",
    "staged",
    "base",
  ];
  const rules = [
    "TEST_SKIPPED",
    "ASSERTION_REMOVED",
    "EMPTY_CATCH",
    "TYPE_SUPPRESSION",
    "TODO_ADDED",
    "EVIDENCE_UNVERIFIABLE",
    "STALE_EVIDENCE",
  ] as const;

  for (let i = 0; i < 2500; i++) {
    const mode = modes[int(0, modes.length - 1)];
    const scope = scopes[int(0, scopes.length - 1)];
    const strict = rand() > 0.5;
    const fCount = int(0, 35);
    const gCount = int(0, 12);
    const findings: CheatFinding[] = Array.from({ length: fCount }, (_, k) => ({
      file: randomString(int(1, 140)),
      line: int(1, 99999),
      rule: rules[int(0, rules.length - 1)],
      severity: rand() > 0.3 ? (rand() > 0.5 ? "block" : "warn") : "waived",
      message: rand() > 0.4 ? randomString(int(0, 120)) : undefined,
      findingId: k % 3 === 0 ? "id-" + k : undefined,
    }));
    const gates: GateResult[] = Array.from({ length: gCount }, () => ({
      name: randomString(int(1, 60)),
      category: "test",
      exit: rand() > 0.2 ? int(0, 127) : null,
      durationMs: int(0, 999999),
      testsRan: int(0, 5000),
      testsPassed: int(0, 5000),
      testsFailed: int(0, 500),
      testsSkipped: int(0, 100),
      expectedFailures: int(0, 50),
      failedTestIds:
        rand() > 0.5
          ? Array.from({ length: int(0, 5) }, () => randomString(int(1, 80)))
          : undefined,
      errorTestIds:
        rand() > 0.5
          ? Array.from({ length: int(0, 5) }, () => randomString(int(1, 80)))
          : undefined,
      error: rand() > 0.4 ? randomString(int(0, 200)) : undefined,
      summary: rand() > 0.5 ? randomString(int(0, 100)) : undefined,
    }));
    const rec = receipt(
      mode,
      findings,
      gates,
      strict,
      rand() > 0.2 ? randomString(int(0, 250)) : undefined,
      int(0, 5),
      rand() > 0.9,
    );
    rec.scope = scope;
    rec.head = rand() > 0.2 ? randomString(int(1, 80)) : undefined;
    rec.strict = strict;
    rec.incomplete = rand() > 0.5;
    rec.skipped = int(0, 20);
    rec.report = rand() > 0.3 ? randomString(int(1, 120)) : undefined;

    const raw = json(rec) + "\n";
    const byteLen = Buffer.byteLength(raw, "utf8");
    expect(byteLen).toBeLessThanOrEqual(768);
    expect(raw.includes("\uFFFD")).toBe(false);
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    for (const k of Object.keys(parsed)) {
      expect(V1_ALLOWED_KEYS.has(k)).toBe(true);
    }
    expect(parsed.schemaVersion).toBe(1);
    expect((parsed.omitted as number) >= 0).toBe(true);
  }
}, 30000);
