import { expect, test } from "vitest";
import {
  canRetry,
  classifyFailure,
  decodeExit,
  isInfraGate,
  type FailureFacts,
} from "../src/gate/failure";

function baseFacts(overrides: Partial<FailureFacts> = {}): FailureFacts {
  return {
    phase: "post_exit",
    spawnConfirmed: true,
    timedOut: false,
    cancelled: false,
    signal: null,
    exit: 1,
    errnoCode: null,
    runnerError: null,
    hasTestFailureEvidence: false,
    diagnosisSource: "exit",
    platform: "win32",
    ...overrides,
  };
}

test("T1: decodeExit normalizes signed/unsigned int32 and maps win32 labels only", () => {
  const table: Array<[number, number, string | null]> = [
    [4294963202, -4094, "UV_UNKNOWN"],
    [-4094, -4094, "UV_UNKNOWN"],
    [4294963204, -4092, "UV_EACCES"],
    [-4092, -4092, "UV_EACCES"],
    [4294963238, -4058, "UV_ENOENT"],
    [-4058, -4058, "UV_ENOENT"],
    [0xc0000005, -1073741819, "STATUS_ACCESS_VIOLATION"],
    [0xc00000fd, -1073741571, "STATUS_STACK_OVERFLOW"],
    [0, 0, null],
    [1, 1, null],
    [127, 127, null],
    [9009, 9009, null],
    [0x7fffffff, 2147483647, null],
    [0x80000000, -2147483648, null],
    [0xffffffff, -1, null],
  ];

  for (const [input, signed, label] of table) {
    expect(decodeExit(input, "win32")).toEqual({
      exitCodeSigned: signed,
      exitCodeLabel: label,
    });
    expect(decodeExit(input, "linux")).toEqual({
      exitCodeSigned: signed,
      exitCodeLabel: null,
    });
  }

  for (const bad of [
    null,
    undefined,
    Number.NaN,
    1.5,
    -2147483649,
    4294967296,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ]) {
    expect(decodeExit(bad as number | null, "win32")).toEqual({
      exitCodeSigned: null,
      exitCodeLabel: null,
    });
  }
});

test("T1: exit 4294963202 after spawn is crash (no retry); pre-spawn UNKNOWN is spawn_error", () => {
  const afterSpawn = baseFacts({ exit: 4294963202, platform: "win32" });
  expect(classifyFailure(afterSpawn)).toEqual({
    failureKind: "crash",
    infraFailure: false,
    exitCodeSigned: -4094,
    exitCodeLabel: "UV_UNKNOWN",
    signal: null,
  });
  expect(
    canRetry(afterSpawn, { retries: 2, attempt: 1, remainingMs: 5000, delayMs: 50 }),
  ).toBe(false);

  const preSpawn = baseFacts({
    phase: "spawn",
    spawnConfirmed: false,
    exit: null,
    errnoCode: "UNKNOWN",
    errnoSource: "child_error_event",
    syscall: "spawn",
    diagnosisSource: "spawn_error",
    platform: "win32",
  });
  expect(classifyFailure(preSpawn)).toEqual({
    failureKind: "spawn_error",
    infraFailure: true,
    exitCodeSigned: null,
    exitCodeLabel: null,
    signal: null,
  });
  expect(
    canRetry(preSpawn, { retries: 2, attempt: 1, remainingMs: 5000, delayMs: 50 }),
  ).toBe(true);
});

test("T1/T4: priority order and retry eligibility rules", () => {
  // Timeout wins over signal and test evidence.
  expect(
    classifyFailure(
      baseFacts({
        timedOut: true,
        signal: "SIGKILL",
        exit: null,
        hasTestFailureEvidence: true,
        diagnosisSource: "timer",
      }),
    ).failureKind,
  ).toBe("timeout");

  // Preflight cwd missing is spawn_error, non-retryable.
  const preflight = baseFacts({
    phase: "preflight",
    spawnConfirmed: false,
    exit: null,
    diagnosisSource: "preflight",
  });
  expect(classifyFailure(preflight).failureKind).toBe("spawn_error");
  expect(classifyFailure(preflight).infraFailure).toBe(true);
  expect(
    canRetry(preflight, { retries: 2, attempt: 1, remainingMs: 5000, delayMs: 50 }),
  ).toBe(false);

  // Test failure evidence beats shell missing confirmation.
  expect(
    classifyFailure(
      baseFacts({
        exit: 127,
        hasTestFailureEvidence: true,
        shellMissingConfirmed: true,
        diagnosisSource: "parser",
      }),
    ),
  ).toMatchObject({ failureKind: "assertion", infraFailure: false });

  // Unconfirmed 127/9009 -> assertion (BLOCKED), not infra.
  for (const code of [1, 2, 127, 9009]) {
    expect(classifyFailure(baseFacts({ exit: code }))).toMatchObject({
      failureKind: "assertion",
      infraFailure: false,
    });
  }

  // Missing-shell diagnostics leave the exit classified as an assertion.
  const shellMissing = baseFacts({
    exit: 127,
    shellMissingConfirmed: true,
    diagnosisSource: "shell_confirmed",
  });
  expect(classifyFailure(shellMissing)).toMatchObject({
    failureKind: "assertion",
    infraFailure: false,
  });
  expect(
    canRetry(shellMissing, { retries: 2, attempt: 1, remainingMs: 5000, delayMs: 50 }),
  ).toBe(false);

  // Permanent spawn errnos do not retry.
  for (const code of ["ENOENT", "EACCES", "EPERM", "EINVAL"]) {
    const f = baseFacts({
      phase: "spawn",
      spawnConfirmed: false,
      exit: null,
      errnoCode: code,
      errnoSource: "child_error_event",
      syscall: "spawn",
      diagnosisSource: "spawn_error",
    });
    expect(classifyFailure(f).failureKind).toBe("spawn_error");
    expect(
      canRetry(f, { retries: 2, attempt: 1, remainingMs: 5000, delayMs: 50 }),
    ).toBe(false);
  }

  // Transient spawn errnos retry only within quota, budget, and non-cancelled state.
  for (const code of ["EAGAIN", "EMFILE", "ENFILE", "UNKNOWN", "UV_UNKNOWN"]) {
    const f = baseFacts({
      phase: "spawn",
      spawnConfirmed: false,
      exit: null,
      errnoCode: code,
      errnoSource: "child_error_event",
      syscall: "spawn",
      diagnosisSource: "spawn_error",
    });
    expect(
      canRetry(f, { retries: 2, attempt: 1, remainingMs: 500, delayMs: 50 }),
    ).toBe(true);
    expect(
      canRetry(f, { retries: 2, attempt: 2, remainingMs: 500, delayMs: 100 }),
    ).toBe(true);
    expect(
      canRetry(f, { retries: 2, attempt: 3, remainingMs: 500, delayMs: 100 }),
    ).toBe(false);
    expect(
      canRetry(f, { retries: 2, attempt: 1, remainingMs: 40, delayMs: 50 }),
    ).toBe(false);
    expect(
      canRetry(
        { ...f, cancelled: true },
        { retries: 2, attempt: 1, remainingMs: 500, delayMs: 50 },
      ),
    ).toBe(false);
  }

  // Invalid exit without other cause -> crash.
  expect(classifyFailure(baseFacts({ exit: Number.NaN }))).toMatchObject({
    failureKind: "crash",
    infraFailure: false,
    exitCodeSigned: null,
    exitCodeLabel: null,
  });

  // Clean exit 0 -> null.
  expect(classifyFailure(baseFacts({ exit: 0 }))).toEqual({
    failureKind: null,
    infraFailure: false,
    exitCodeSigned: 0,
    exitCodeLabel: null,
    signal: null,
  });
});

test("isInfraGate respects explicit boolean flag over child-controlled INFRA: text", () => {
  expect(isInfraGate({ infraFailure: false, error: "INFRA: spoofed" })).toBe(false);
  expect(isInfraGate({ infraFailure: true, error: "custom" })).toBe(true);
  expect(isInfraGate({ error: "INFRA: legacy" })).toBe(true);
  expect(isInfraGate({ error: "FAILED" })).toBe(false);
  expect(isInfraGate({})).toBe(false);
});

test("retry requires a transient errno from a spawn syscall", () => {
  const facts = baseFacts({ phase: "spawn", spawnConfirmed: false, exit: null });
  const policy = { retries: 2, attempt: 1, remainingMs: 500, delayMs: 50 };

  expect(classifyFailure(facts)).toMatchObject({
    failureKind: "spawn_error",
    infraFailure: true,
  });
  expect(canRetry(facts, policy)).toBe(false);
  expect(canRetry({ ...facts, errnoCode: "UNKNOWN" }, policy)).toBe(false);
  expect(canRetry({
    ...facts,
    errnoCode: "UNKNOWN",
    errnoSource: "spawn_throw",
    syscall: "open",
  }, policy)).toBe(false);
  expect(canRetry({
    ...facts,
    errnoCode: "EAGAIN",
    errnoSource: "child_error_event",
    syscall: "spawn /bin/sh",
  }, policy)).toBe(true);
});

test.each([
  { retries: NaN },
  { retries: 1.5 },
  { attempt: NaN },
  { attempt: 1.5 },
  { remainingMs: NaN },
  { delayMs: NaN },
  { delayMs: -1 },
  { remainingMs: 50 },
])("rejects invalid retry policy %o", (override) => {
  const facts = baseFacts({
    phase: "spawn",
    spawnConfirmed: false,
    exit: null,
    errnoCode: "EAGAIN",
    errnoSource: "spawn_throw",
    syscall: "uv_spawn",
  });
  expect(canRetry(facts, {
    retries: 2,
    attempt: 1,
    remainingMs: 500,
    delayMs: 50,
    ...override,
  })).toBe(false);
});
