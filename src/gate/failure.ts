import type { Category, FailureKind, GateResult } from "../types";

export const RETRY_DELAYS_MS = [50, 100] as const;

export const TRANSIENT_SPAWN_ERRNOS = new Set([
  "EAGAIN",
  "EMFILE",
  "ENFILE",
  "UNKNOWN",
  "UV_UNKNOWN",
]);

const INT32_MIN = -2147483648;
const UINT32_MAX = 4294967295;
const INT32_SIGN_BIT = 2147483648;
const UINT32_MOD = 4294967296;

// Explicit local table from libuv errno.h and Microsoft MS-ERREF (win32 only).
const WIN32_EXIT_LABELS = new Map<number, string>([
  [-4094, "UV_UNKNOWN"],
  [-4092, "UV_EACCES"],
  [-4058, "UV_ENOENT"],
  [-1073741819, "STATUS_ACCESS_VIOLATION"], // 0xC0000005
  [-1073741571, "STATUS_STACK_OVERFLOW"], // 0xC00000FD
]);

export type DecodedExit = {
  exitCodeSigned: number | null;
  exitCodeLabel: string | null;
};

export function decodeExit(
  exit: number | null | undefined,
  platform: NodeJS.Platform = process.platform,
): DecodedExit {
  if (
    typeof exit !== "number" ||
    !Number.isFinite(exit) ||
    !Number.isInteger(exit) ||
    exit < INT32_MIN ||
    exit > UINT32_MAX
  ) {
    return { exitCodeSigned: null, exitCodeLabel: null };
  }
  const normalized = Object.is(exit, -0) ? 0 : exit;
  const signed =
    normalized >= INT32_SIGN_BIT ? normalized - UINT32_MOD : normalized;
  const label =
    platform === "win32" ? (WIN32_EXIT_LABELS.get(signed) ?? null) : null;
  return { exitCodeSigned: signed, exitCodeLabel: label };
}

export type FailurePhase =
  | "preflight"
  | "spawn"
  | "running"
  | "post_exit"
  | "internal";

export type DiagnosisSource =
  | "timer"
  | "spawn_error"
  | "preflight"
  | "signal"
  | "parser"
  | "shell_confirmed"
  | "snapshot_dep"
  | "internal"
  | "exit"
  | "none";

type ErrnoSource = "spawn_throw" | "child_error_event";

export type FailureFacts = {
  phase: FailurePhase;
  category?: Category;
  spawnConfirmed: boolean;
  timedOut: boolean;
  cancelled: boolean;
  signal: string | null;
  exit: number | null;
  errnoCode: string | null;
  errnoSource?: ErrnoSource | null;
  syscall?: string | null;
  runnerError: string | null;
  hasTestFailureEvidence: boolean;
  diagnosisSource: DiagnosisSource;
  platform?: NodeJS.Platform;
  shellMissingConfirmed?: boolean;
  snapshotDepMissing?: boolean;
  internalInfra?: boolean;
};

export type FailureClassification = {
  failureKind: FailureKind | null;
  infraFailure: boolean;
  exitCodeSigned: number | null;
  exitCodeLabel: string | null;
  signal: string | null;
};

export function classifyFailure(facts: FailureFacts): FailureClassification {
  const platform = facts.platform ?? process.platform;
  const signal = facts.signal ?? null;

  // 1. Runner timeout timer actually expired.
  if (facts.timedOut) {
    return {
      failureKind: "timeout",
      infraFailure: false,
      exitCodeSigned: null,
      exitCodeLabel: null,
      signal,
    };
  }

  // 2. Spawn threw or child emitted error before spawn event (no active pid).
  if (facts.phase === "spawn" && !facts.spawnConfirmed) {
    return {
      failureKind: "spawn_error",
      infraFailure: true,
      exitCodeSigned: null,
      exitCodeLabel: null,
      signal: null,
    };
  }

  // 3. Preflight cwd unavailable.
  if (facts.phase === "preflight") {
    return {
      failureKind: "spawn_error",
      infraFailure: true,
      exitCodeSigned: null,
      exitCodeLabel: null,
      signal: null,
    };
  }

  const decoded = decodeExit(facts.exit, platform);
  const isNtStatus =
    decoded.exitCodeLabel !== null &&
    decoded.exitCodeLabel.startsWith("STATUS_");
  const isUvExit =
    decoded.exitCodeLabel !== null && decoded.exitCodeLabel.startsWith("UV_");

  // 4. External termination signal, null exit without timeout/spawn, or registered NTSTATUS.
  if (
    signal !== null ||
    isNtStatus ||
    (facts.exit === null &&
      facts.phase !== "spawn" &&
      !facts.internalInfra &&
      !facts.hasTestFailureEvidence)
  ) {
    return {
      failureKind: "crash",
      infraFailure: false,
      exitCodeSigned: decoded.exitCodeSigned,
      exitCodeLabel: decoded.exitCodeLabel,
      signal,
    };
  }

  const isTest = (facts.category ?? "test") === "test";

  // 5. Verified test failure evidence takes precedence over shell/missing-dep guesses.
  if (isTest && facts.hasTestFailureEvidence) {
    return {
      failureKind: "assertion",
      infraFailure: false,
      exitCodeSigned: decoded.exitCodeSigned,
      exitCodeLabel: decoded.exitCodeLabel,
      signal,
    };
  }

  // 8. Windows UV_* exit code after process started (does not prove spawn failure).
  if (facts.spawnConfirmed && isUvExit) {
    return {
      failureKind: "crash",
      infraFailure: false,
      exitCodeSigned: decoded.exitCodeSigned,
      exitCodeLabel: decoded.exitCodeLabel,
      signal,
    };
  }

  // 9. Trusted internal runner/control error or unhandled runner failure.
  if (facts.internalInfra || facts.phase === "internal") {
    return {
      failureKind: "crash",
      infraFailure: true,
      exitCodeSigned: decoded.exitCodeSigned,
      exitCodeLabel: decoded.exitCodeLabel,
      signal,
    };
  }

  // Invalid non-null exit value without other cause -> crash.
  if (facts.exit !== null && decoded.exitCodeSigned === null) {
    return {
      failureKind: "crash",
      infraFailure: false,
      exitCodeSigned: null,
      exitCodeLabel: null,
      signal,
    };
  }

  // 11. Clean exit 0 without error, signal, or test failure.
  if (facts.exit === 0 && !facts.runnerError && signal === null) {
    return {
      failureKind: null,
      infraFailure: false,
      exitCodeSigned: 0,
      exitCodeLabel: null,
      signal: null,
    };
  }

  // 10. All other nonzero exits (1, 2, unconfirmed 127/9009, compile/lint, spoofed INFRA: logs).
  return {
    failureKind: isTest ? "assertion" : "command_failed",
    infraFailure: false,
    exitCodeSigned: decoded.exitCodeSigned,
    exitCodeLabel: decoded.exitCodeLabel,
    signal,
  };
}

export type RetryPolicy = {
  retries?: number;
  attempt: number;
  remainingMs: number;
  delayMs: number;
};

export function canRetry(facts: FailureFacts, policy: RetryPolicy): boolean {
  const maxRetries = policy.retries ?? 0;
  if (!Number.isInteger(maxRetries) || maxRetries <= 0 || maxRetries > 2) {
    return false;
  }
  if (
    !Number.isInteger(policy.attempt) ||
    policy.attempt < 1 ||
    policy.attempt > maxRetries
  ) {
    return false;
  }
  if (!Number.isFinite(policy.remainingMs)) return false;
  if (!Number.isFinite(policy.delayMs) || policy.delayMs < 0) return false;
  if (facts.cancelled || facts.timedOut || facts.hasTestFailureEvidence) {
    return false;
  }
  if (facts.phase !== "spawn" || facts.spawnConfirmed) return false;
  if (
    (facts.errnoSource !== "spawn_throw" &&
      facts.errnoSource !== "child_error_event") ||
    typeof facts.syscall !== "string" ||
    !/^(?:uv_)?spawn(?:\s|$)/i.test(facts.syscall)
  ) {
    return false;
  }
  if (!facts.errnoCode || !TRANSIENT_SPAWN_ERRNOS.has(facts.errnoCode)) {
    return false;
  }
  if (policy.remainingMs <= policy.delayMs) return false;
  return classifyFailure(facts).failureKind === "spawn_error";
}

export function isInfraGate(
  gate: Pick<GateResult, "infraFailure" | "error">,
): boolean {
  if (typeof gate.infraFailure === "boolean") return gate.infraFailure;
  return Boolean(gate.error?.startsWith("INFRA:"));
}

export function classifyLegacyGate(
  gate: Pick<
    GateResult,
    | "category"
    | "exit"
    | "error"
    | "signal"
    | "failedTestIds"
    | "errorTestIds"
    | "testsFailed"
    | "failureKind"
    | "infraFailure"
  >,
  platform: NodeJS.Platform = process.platform,
): FailureClassification {
  if (gate.failureKind !== undefined) {
    const decoded = decodeExit(gate.exit, platform);
    return {
      failureKind: gate.failureKind,
      infraFailure: isInfraGate(gate),
      exitCodeSigned: decoded.exitCodeSigned,
      exitCodeLabel: decoded.exitCodeLabel,
      signal: gate.signal ?? null,
    };
  }
  const hasTestFailure = Boolean(
    (gate.testsFailed ?? 0) > 0 ||
      (gate.failedTestIds?.length ?? 0) > 0 ||
      (gate.errorTestIds?.length ?? 0) > 0 ||
      (gate.error &&
        /^(?:FAILED_TESTS|ZERO_TESTS|STALE_REPORT_FILE|PARTIAL_TEST_OUTPUT|UNVERIFIED_TEST_OUTPUT|SKIPPED_OR_EXPECTED_FAILURES)$/.test(
          gate.error,
        )),
  );
  const timedOut = gate.error === "TIMEOUT" && gate.exit === null;
  const legacyInfra = isInfraGate(gate);
  if (timedOut) {
    return classifyFailure({
      phase: "running",
      spawnConfirmed: true,
      timedOut: true,
      cancelled: false,
      signal: gate.signal ?? null,
      exit: null,
      errnoCode: null,
      runnerError: gate.error ?? null,
      hasTestFailureEvidence: hasTestFailure,
      diagnosisSource: "timer",
      platform,
    });
  }
  if (legacyInfra && !hasTestFailure) {
    const decoded = decodeExit(gate.exit, platform);
    return {
      failureKind: "spawn_error",
      infraFailure: true,
      exitCodeSigned: decoded.exitCodeSigned,
      exitCodeLabel: decoded.exitCodeLabel,
      signal: gate.signal ?? null,
    };
  }
  return classifyFailure({
    phase: "post_exit",
    category: gate.category,
    spawnConfirmed: gate.exit !== null,
    timedOut: false,
    cancelled: false,
    signal: gate.signal ?? null,
    exit: gate.exit,
    errnoCode: null,
    runnerError: gate.error ?? null,
    hasTestFailureEvidence: hasTestFailure,
    diagnosisSource: gate.error ? "parser" : "exit",
    platform,
  });
}
