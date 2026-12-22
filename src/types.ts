export type Verdict = "PASS" | "WARN" | "BLOCKED" | "ERROR";
export type ExitCode = 0 | 1 | 2;
export type Config = {
  allowlist: string[];
  timeoutMs: number;
  testCommand?: string;
};
import type { Rule } from "./scanner/registry";
export type { Rule };
export type Line = {
  file: string;
  line: number;
  text: string;
  added: boolean;
  code?: string;
  literals?: string[];
  comment?: string;
  managed?: boolean;
  pair?: string;
  weakened?: boolean;
};
export type CheatFinding = {
  file: string;
  line: number;
  rule: Rule;
  severity: "block" | "warn";
  message?: string;
  before?: string;
  after?: string;
};
export type GateResult = {
  name: string;
  exit: number | null;
  durationMs: number;
  cmd?: string;
  testsRan?: number;
  testsPassed?: number;
  testsFailed?: number;
  testsSkipped?: number;
  expectedFailures?: number;
  failedTestIds?: string[];
  errorTestIds?: string[];
  error?: string;
  summary?: string;
};
export type Receipt = {
  schemaVersion: 1;
  status: Verdict;
  mode: "full" | "fast" | "no-exec";
  summary: {
    blockers: number;
    warnings: number;
    gatesPassed: number;
    gatesFailed: number;
  };
  findings: CheatFinding[];
  gates: GateResult[];
  omitted: number;
  note?: string;
};
