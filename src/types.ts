export type Verdict = "PASS" | "WARN" | "BLOCKED" | "ERROR";
export type ExitCode = 0 | 1 | 2;
export type Config = {
  allowlist: string[];
  timeoutMs: number;
  testCommand?: string;
};
export type Line = { file: string; line: number; added: boolean; text: string };
export type Rule =
  | "TEST_SKIPPED"
  | "ASSERTION_REMOVED"
  | "EMPTY_CATCH"
  | "TYPE_SUPPRESSION"
  | "HARDCODED_MOCK_IN_PROD"
  | "TODO_ADDED"
  | "CONSOLE_DEBUG_LEFT"
  | "CONFIG_WEAKENED"
  | "VERDICTGATE_TAMPERED";
export type CheatFinding = { file: string; line: number; rule: Rule };
export type GateResult = { name: string; exit: number | null; error?: string };
export type Receipt = {
  status: Verdict;
  findings: CheatFinding[];
  gates: GateResult[];
  note?: string;
};
