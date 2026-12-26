// Vendor-agnostic contracts for the optional semantic layer.
// Nothing here names a specific provider, endpoint or model family.

export const SEMANTIC_RULES = [
  "SEM_BEHAVIOR_CHANGE_HIDDEN",
  "SEM_TEST_INTENT_WEAKENED",
  "SEM_SUSPICIOUS_SPECIAL_CASE",
  "SEM_AUTH_FAIL_OPEN",
  "SEM_ERROR_SWALLOWED_SEMANTIC",
] as const;

/** Disjoint from the deterministic `Rule` set in `src/scanner/registry`. */
export type SemanticRule = (typeof SEMANTIC_RULES)[number];

export type SemanticConfidence = "low" | "medium" | "high";

/**
 * Raw claim proposed by a model. It carries no severity, status, exit code
 * or waiver fields: a proposal can only ever add review evidence.
 */
export type SemanticProposal = {
  readonly rule: SemanticRule;
  readonly file: string;
  readonly line: number;
  readonly quote: string;
  readonly confidence: SemanticConfidence;
  readonly rationale: string;
};

/**
 * Validated, citation-checked proposal. Severity is always "review" so that
 * `--strict` never escalates nondeterministic model output to BLOCKED.
 */
export type SemanticFinding = SemanticProposal & {
  readonly severity: "review";
  readonly source: "semantic";
};

export type EgressLine = {
  readonly line: number;
  readonly text: string;
  /** true for `+` lines; false for unchanged context lines. Never deleted lines. */
  readonly added: boolean;
};

export type EgressHunk = {
  readonly startLine: number;
  readonly lines: readonly EgressLine[];
};

export type EgressFile = {
  readonly path: string;
  readonly hunks: readonly EgressHunk[];
};

/** The exact, already-redacted bytes that are allowed to leave the machine. */
export type EgressPayload = {
  readonly files: readonly EgressFile[];
  readonly bytes: number;
  readonly sha256: string;
  readonly fileCount: number;
  readonly hunkCount: number;
  readonly truncated: boolean;
  readonly redactions: number;
  readonly droppedHunks: number;
  readonly droppedFiles: readonly string[];
};

export type SemanticStatus =
  | "not_run"
  | "dry_run"
  | "ran"
  | "unavailable"
  | "skipped_by_policy"
  | "internal_error";

export type SemanticPayloadSummary = {
  bytes: number;
  sha256: string;
  files: number;
  hunks: number;
  truncated: boolean;
  redactions: number;
  droppedHunks: number;
};

export type SemanticUsage = {
  promptTokens: number;
  completionTokens: number;
};

/** Optional Schema v2 block, present only with --semantic / --semantic-dry-run. */
export type SemanticBlock = {
  status: SemanticStatus;
  provider: string | null;
  model: string | null;
  promptVersion: string;
  payload: SemanticPayloadSummary;
  latencyMs: number;
  usage: SemanticUsage | null;
  findings: readonly SemanticFinding[];
  rejectedClaims: number;
  reason?: string;
};

export type ProviderCallOptions = {
  readonly model: string;
  readonly promptVersion: string;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
};

export type ProviderAuditResult = {
  /** Untrusted model output; must pass `validateProposals` before use. */
  readonly proposals: readonly unknown[];
  readonly model: string;
  readonly latencyMs: number;
  readonly usage: SemanticUsage | null;
};

/** Pluggable provider contract. Adapters live outside the semantic core. */
export interface SemanticProvider {
  readonly name: string;
  readonly defaultModel: string;
  audit(
    payload: EgressPayload,
    opts: ProviderCallOptions,
  ): Promise<ProviderAuditResult>;
}
