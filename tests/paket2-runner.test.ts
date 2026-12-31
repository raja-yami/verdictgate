import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const spawnMock = vi.fn();
const spawnSyncMock = vi.fn((..._args: unknown[]) => ({ status: 0 }));

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    spawn: (...args: unknown[]) => spawnMock(...args),
    spawnSync: (...args: unknown[]) => spawnSyncMock(...args),
  };
});

import { isConfirmedShellMissing, killActiveGates, run } from "../src/gate/runner";
import { execute } from "../src/gate";
import { computePackageCoverage } from "../src/git/packages";
import { exitCodeOf, receipt } from "../src/reporter/receipt";
import type { Config } from "../src/types";

class FakeChild extends EventEmitter {
  pid?: number;
  stdout = Object.assign(new EventEmitter(), {
    setEncoding() {
      return this;
    },
    destroy() {},
  });
  stderr = Object.assign(new EventEmitter(), {
    setEncoding() {
      return this;
    },
    destroy() {},
  });
  stdin = Object.assign(new EventEmitter(), {
    end: vi.fn(),
  });
  kill = vi.fn();
  constructor(pid?: number) {
    super();
    this.pid = pid;
  }
}

let tempDir: string;

beforeEach(() => {
  spawnMock.mockReset();
  spawnSyncMock.mockReset().mockReturnValue({ status: 0 });
  tempDir = mkdtempSync(join(tmpdir(), "vg-p2-runner-"));
});

afterEach(() => {
  killActiveGates();
  rmSync(tempDir, { recursive: true, force: true });
});

function emitTapPass(child: FakeChild) {
  queueMicrotask(() => {
    child.emit("spawn");
    child.stdout.emit("data", "TAP version 13\nok 1 - alpha\n1..1\n");
    child.emit("close", 0, null);
  });
}

function emitPreSpawnError(child: FakeChild, code?: string) {
  queueMicrotask(() => {
    const err = Object.assign(new Error("spawn failed"), { code, syscall: "spawn" });
    child.emit("error", err);
  });
}

test("T2: EAGAIN -> success retries and yields one passing gate with attempts=2", async () => {
  const c1 = new FakeChild(undefined);
  const c2 = new FakeChild(1234);
  spawnMock.mockImplementationOnce(() => {
    emitPreSpawnError(c1, "EAGAIN");
    return c1;
  });
  spawnMock.mockImplementationOnce(() => {
    emitTapPass(c2);
    return c2;
  });

  const res = await run("test", "node --test", 5000, false, false, "test", undefined, {
    cwd: tempDir,
    retries: 2,
  });
  expect(res.exit).toBe(0);
  expect(res.error).toBeUndefined();
  expect(res.failureKind).toBeNull();
  expect(res.attempts).toBe(2);
  expect(res.infraFailure).toBe(false);
  expect(res.testsPassed).toBe(1);
  expect(spawnMock).toHaveBeenCalledTimes(2);
});

test("T2: EAGAIN x3 stops at attempts=3 with spawn_error; default retries=0 stops at 1", async () => {
  spawnMock.mockImplementation(() => {
    const c = new FakeChild(undefined);
    emitPreSpawnError(c, "EAGAIN");
    return c;
  });

  const retried = await run("test", "node --test", 5000, false, false, "test", undefined, {
    cwd: tempDir,
    retries: 2,
  });
  expect(retried.attempts).toBe(3);
  expect(retried.exit).toBeNull();
  expect(retried.failureKind).toBe("spawn_error");
  expect(retried.infraFailure).toBe(true);
  expect(spawnMock).toHaveBeenCalledTimes(3);

  spawnMock.mockClear();
  const noRetry = await run("test", "node --test", 5000, false, false, "test", undefined, {
    cwd: tempDir,
  });
  expect(noRetry.attempts).toBe(1);
  expect(noRetry.failureKind).toBe("spawn_error");
  expect(spawnMock).toHaveBeenCalledTimes(1);
});

test("T2: EAGAIN -> assertion stops at attempts=2 BLOCKED; ENOENT/EACCES once; missing cwd attempts=0", async () => {
  const c1 = new FakeChild(undefined);
  const c2 = new FakeChild(5678);
  spawnMock.mockImplementationOnce(() => {
    emitPreSpawnError(c1, "EAGAIN");
    return c1;
  });
  spawnMock.mockImplementationOnce(() => {
    queueMicrotask(() => {
      c2.emit("spawn");
      c2.stderr.emit("data", "assertion failed\n");
      c2.emit("close", 1, null);
    });
    return c2;
  });

  const res = await run("test", "node --test", 5000, false, false, "test", undefined, {
    cwd: tempDir,
    retries: 2,
  });
  expect(res.attempts).toBe(2);
  expect(res.failureKind).toBe("assertion");
  expect(res.infraFailure).toBe(false);

  for (const code of ["ENOENT", "EACCES"]) {
    spawnMock.mockReset();
    spawnMock.mockImplementation(() => {
      const c = new FakeChild(undefined);
      emitPreSpawnError(c, code);
      return c;
    });
    const perm = await run("test", "node --test", 5000, false, false, "test", undefined, {
      cwd: tempDir,
      retries: 2,
    });
    expect(perm.attempts).toBe(1);
    expect(perm.failureKind).toBe("spawn_error");
    expect(spawnMock).toHaveBeenCalledTimes(1);
  }

  // Preflight cwd missing via execute() (configured path) -> attempts=0, spawn_error, no spawn.
  spawnMock.mockReset();
  const cfg: Config = {
    allowlist: [],
    timeoutMs: 5000,
    retries: 2,
    gates: [{ name: "missing", cwd: "does-not-exist", cmd: "node -v", category: "test" }],
  };
  const out = await execute(cfg, false, false, [], tempDir, { allowRetries: true });
  expect(out).toHaveLength(1);
  expect(out[0]).toMatchObject({
    exit: null,
    attempts: 0,
    failureKind: "spawn_error",
    infraFailure: true,
  });
  expect(spawnMock).not.toHaveBeenCalled();
});

test("T3: timeout, signal SIGKILL, sync throw, double error+close, and deadline budget", async () => {
  // Timeout wins even if error and close fire after timer.
  const cTimeout = new FakeChild(999);
  spawnMock.mockImplementationOnce(() => {
    queueMicrotask(() => {
      cTimeout.emit("spawn");
    });
    return cTimeout;
  });
  const tRes = await run("test", "sleep 10", 30, false, false, "test", undefined, {
    cwd: tempDir,
    retries: 2,
  });
  expect(tRes.failureKind).toBe("timeout");
  expect(tRes.exit).toBeNull();
  expect(tRes.error).toBe("TIMEOUT");
  expect(tRes.attempts).toBe(1);

  // External signal SIGKILL without timer -> crash.
  const cSig = new FakeChild(1000);
  spawnMock.mockImplementationOnce(() => {
    queueMicrotask(() => {
      cSig.emit("spawn");
      cSig.emit("close", null, "SIGKILL");
    });
    return cSig;
  });
  const sRes = await run("test", "boom", 5000, false, false, "test", undefined, {
    cwd: tempDir,
    retries: 2,
  });
  expect(sRes.failureKind).toBe("crash");
  expect(sRes.signal).toBe("SIGKILL");
  expect(sRes.infraFailure).toBe(false);
  expect(sRes.attempts).toBe(1);

  // Synchronous throw EAGAIN with deadline 40ms does not start retry costing 50ms.
  spawnMock.mockReset();
  spawnMock.mockImplementation(() => {
    throw Object.assign(new Error("EAGAIN sync"), { code: "EAGAIN", syscall: "spawn" });
  });
  const budgetRes = await run("test", "node -v", 40, false, false, "test", undefined, {
    cwd: tempDir,
    retries: 2,
  });
  expect(budgetRes.failureKind).toBe("spawn_error");
  expect(budgetRes.attempts).toBe(1);
  expect(spawnMock).toHaveBeenCalledTimes(1);

  // Double error + close settles once without crash.
  const cDouble = new FakeChild(undefined);
  spawnMock.mockReset();
  spawnMock.mockImplementationOnce(() => {
    queueMicrotask(() => {
      cDouble.emit("error", Object.assign(new Error("ENOENT"), { code: "ENOENT" }));
      cDouble.emit("close", 127, null);
    });
    return cDouble;
  });
  const dRes = await run("test", "missing", 5000, false, false, "test", undefined, {
    cwd: tempDir,
    retries: 2,
  });
  expect(dRes.failureKind).toBe("spawn_error");
  expect(dRes.attempts).toBe(1);
});

test("T4: spoofed INFRA: and command not found logs remain assertion; unconfirmed 127/9009 is assertion", async () => {
  for (const exit of [1, 2, 127, 9009]) {
    spawnMock.mockReset();
    const c = new FakeChild(2000);
    spawnMock.mockImplementationOnce(() => {
      queueMicrotask(() => {
        c.emit("spawn");
        c.stderr.emit("data", "INFRA: spoofed\ncommand not found\n");
        c.emit("close", exit, null);
      });
      return c;
    });
    const res = await run("test", "node --test", 5000, false, false, "test", undefined, {
      cwd: tempDir,
      retries: 2,
    });
    expect(res.failureKind).toBe("assertion");
    expect(res.infraFailure).toBe(false);
    expect(res.attempts).toBe(1);
  }

  // The package script executable matches the shell diagnostic.
  writeFileSync(
    join(tempDir, "package.json"),
    JSON.stringify({ scripts: { test: "missing_vg_command_9999" } }),
  );
  spawnMock.mockReset();
  const cMiss = new FakeChild(3000);
  spawnMock.mockImplementationOnce(() => {
    queueMicrotask(() => {
      cMiss.emit("spawn");
      if (process.platform === "win32") {
        cMiss.stderr.emit(
          "data",
          "'missing_vg_command_9999' is not recognized as an internal or external command,\noperable program or batch file.\n",
        );
        cMiss.emit("close", 1, null);
      } else {
        cMiss.stderr.emit("data", "sh: 1: missing_vg_command_9999: not found\n");
        cMiss.emit("close", 127, null);
      }
    });
    return cMiss;
  });
  const mRes = await run("test", "npm run test", 5000, false, false, "test", undefined, {
    cwd: tempDir,
    retries: 2,
  });
  expect(mRes.failureKind).toBe("assertion");
  expect(mRes.infraFailure).toBe(false);
  expect(mRes.attempts).toBe(1);
  expect(mRes.exit).toBe(process.platform === "win32" ? 1 : 127);
  expect(mRes.error).toContain("unavailable");
});

test("T2: allowRetries=false keeps retries at 0 even when config.retries is 2", async () => {
  spawnMock.mockReset();
  spawnMock.mockImplementation(() => {
    const c = new FakeChild(undefined);
    emitPreSpawnError(c, "EAGAIN");
    return c;
  });
  const cfg: Config = {
    allowlist: [],
    timeoutMs: 5000,
    retries: 2,
    gates: [{ name: "t", cmd: "node -v", category: "test" }],
  };
  const out = await execute(cfg, false, false, [], tempDir, { allowRetries: false });
  expect(out[0].attempts).toBe(1);
  expect(out[0].failureKind).toBe("spawn_error");
  expect(spawnMock).toHaveBeenCalledTimes(1);
});

test("snapshotDepMissing does not mask real test failures in snapshotMode", async () => {
  const cases = [
    {
      label: "testsPassed > 0 alongside ERR_MODULE_NOT_FOUND",
      out: "TAP version 13\nok 1 - passes\nnot ok 2 - loads pkg\n  ---\n  Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'missing-dep-pkg' imported from /app/b.test.mjs\n  ...\n1..2\n# pass 1\n# fail 1\n",
    },
    {
      label: "TypeError alongside ERR_MODULE_NOT_FOUND",
      out: "Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'missing-dep-pkg' imported from /app/a.test.mjs\nTypeError: Cannot read properties of undefined (reading 'foo')\n",
    },
    {
      label: "Vitest/Jest Expected/Received without AssertionError",
      out: "Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'missing-dep-pkg' imported from /app/a.test.mjs\nFAIL src/a.test.ts\nExpected: 2\nReceived: 1\n",
    },
  ];

  for (const tc of cases) {
    spawnMock.mockReset();
    const c = new FakeChild(4000);
    spawnMock.mockImplementationOnce(() => {
      queueMicrotask(() => {
        c.emit("spawn");
        c.stdout.emit("data", tc.out);
        c.emit("close", 1, null);
      });
      return c;
    });
    const res = await run("test", "node --test", 5000, false, false, "test", undefined, {
      cwd: tempDir,
      snapshotMode: true,
    });
    expect(res.failureKind, tc.label).toBe("assertion");
    expect(res.infraFailure, tc.label).toBe(false);
    expect(res.error ?? "", tc.label).not.toContain("Missing snapshot dep");
  }

  // A missing dependency remains informative when the importer path contains an error name.
  spawnMock.mockReset();
  const cPure = new FakeChild(4001);
  spawnMock.mockImplementationOnce(() => {
    queueMicrotask(() => {
      cPure.emit("spawn");
      cPure.stderr.emit(
        "data",
        "Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'missing-dep-pkg' imported from /app/TypeError.mjs\n",
      );
      cPure.emit("close", 1, null);
    });
    return cPure;
  });
  const pureRes = await run("test", "node --test", 5000, false, false, "test", undefined, {
    cwd: tempDir,
    snapshotMode: true,
  });
  expect(pureRes.failureKind).toBe("assertion");
  expect(pureRes.infraFailure).toBe(false);
  expect(pureRes.error).toBe('Missing snapshot dep "missing-dep-pkg"; sync local deps');
});

test.each([
  "sh: 1: missing_vg_command_9999: not found",
  "/bin/sh: 1: missing_vg_command_9999: not found",
  "bash: line 1: missing_vg_command_9999: command not found",
  "zsh: command not found: missing_vg_command_9999",
])("recognizes POSIX shell diagnostic %s", (log) => {
  const cmd = "missing_vg_command_9999";
  expect(isConfirmedShellMissing(127, log, cmd, tempDir, undefined, "linux")).toBe(true);
  expect(isConfirmedShellMissing(127, log, "other_command", tempDir, undefined, "linux")).toBe(false);
});

const missingDepOutput =
  "Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'optional-dep' imported from /app/test.mjs\n";

function mockFailedGate(output: string) {
  spawnMock.mockImplementationOnce(() => {
    const child = new FakeChild(4100);
    queueMicrotask(() => {
      child.emit("spawn");
      child.stderr.emit("data", output);
      child.emit("close", 1, null);
    });
    return child;
  });
}

test("a snapshot TAP failure keeps the blocked verdict and allows the next gate", async () => {
  mockFailedGate(
    "TAP version 13\nnot ok 1 - payment fails\n  ---\n  error: 'PaymentError'\n  ...\n1..1\n# fail 1\n" +
      missingDepOutput,
  );
  spawnMock.mockImplementationOnce(() => {
    const child = new FakeChild(4101);
    emitTapPass(child);
    return child;
  });
  writeFileSync(join(tempDir, "package.json"), "{}");
  const config: Config = {
    allowlist: [],
    timeoutMs: 5000,
    requiredGates: ["test"],
    gates: [
      { name: "payment", cmd: "node --test", category: "test" },
      { name: "lint", cmd: "npm run lint", category: "lint" },
    ],
  };
  const files = ["payment.ts"];
  const gates = await execute(config, false, false, files, tempDir, {
    snapshotMode: true,
  });
  expect(gates).toHaveLength(2);
  expect(gates[0]).toMatchObject({
    exit: 1,
    failureKind: "assertion",
    infraFailure: false,
    testsFailed: 1,
  });
  expect(gates[0].error).not.toContain("Missing snapshot dep");
  expect(gates[1]).toMatchObject({ exit: 0, failureKind: null });
  const { status } = receipt("full", [], gates, false);
  expect(status).toBe("BLOCKED");
  expect(exitCodeOf(status)).toBe(1);
  const { coverage } = computePackageCoverage(files, tempDir, config, gates, false);
  expect(coverage.packageReasons).toEqual(["package_unverified:gate_failed:test"]);
});

test("a structured assertion and runner error preserve their test IDs", async () => {
  const junit = '<testsuite name="payments" tests="2" failures="1" errors="1">' +
    '<testcase name="declined"><failure message="wrong status"/></testcase>' +
    '<testcase name="offline"><error message="network error"/></testcase>' +
    '</testsuite>';
  mockFailedGate(missingDepOutput + junit);
  const result = await run("test", "node --test", 5000, false, false, "test", undefined, {
    cwd: tempDir,
    snapshotMode: true,
    reportFormat: "junit",
  });
  expect(result).toMatchObject({
    failureKind: "assertion",
    infraFailure: false,
    failedTestIds: ["declined"],
    errorTestIds: ["offline"],
  });
  expect(result.error).not.toContain("Missing snapshot dep");
});

test("snapshot diagnosis sees assertion evidence retained from the middle of large output", async () => {
  const filler = ("x".repeat(100) + "\n").repeat(650);
  mockFailedGate(missingDepOutput + filler + "AssertionError: payment mismatch\n" + filler);
  const result = await run("test", "node --test", 5000, false, false, "test", undefined, {
    cwd: tempDir,
    snapshotMode: true,
  });
  expect(result).toMatchObject({ failureKind: "assertion", infraFailure: false });
  expect(result.error).toContain("AssertionError: payment mismatch");
});

test("a snapshot build preserves the compiler diagnostic beside a missing dependency", async () => {
  mockFailedGate("src/pay.ts(1,7): error TS2322: Type mismatch.\n" + missingDepOutput);
  const result = await run("build", "npm run build", 5000, false, false, "build", undefined, {
    cwd: tempDir,
    snapshotMode: true,
  });
  expect(result).toMatchObject({ failureKind: "command_failed", infraFailure: false });
  expect(result.error).toContain("TS2322");
});

test.each([undefined, NaN, 1.5])("does not retry a missing errno or invalid quota %s", async (quota) => {
  spawnMock.mockImplementation(() => {
    const child = new FakeChild();
    emitPreSpawnError(child, quota === undefined ? undefined : "EAGAIN");
    return child;
  });
  const result = await run("test", "node -v", 5000, false, false, "test", undefined, {
    cwd: tempDir,
    retries: quota ?? 2,
  });
  expect(result).toMatchObject({ failureKind: "spawn_error", infraFailure: true, attempts: 1 });
  expect(spawnMock).toHaveBeenCalledTimes(1);
});

test("retry backoff that outlasts the deadline returns the original spawn error", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  try {
    spawnMock.mockImplementationOnce(() => {
      throw Object.assign(new Error("transient spawn failure"), {
        code: "EAGAIN",
        syscall: "spawn",
      });
    });
    const result = run("test", "node -v", 80, false, false, "test", undefined, {
      cwd: tempDir,
      retries: 2,
    });
    await Promise.resolve();
    const now = vi.spyOn(performance, "now").mockReturnValue(81);
    try {
      await vi.advanceTimersByTimeAsync(50);
      expect(await result).toMatchObject({
        error: "INFRA: transient spawn failure",
        failureKind: "spawn_error",
        infraFailure: true,
        attempts: 1,
      });
      expect(spawnMock).toHaveBeenCalledTimes(1);
    } finally {
      now.mockRestore();
    }
  } finally {
    vi.useRealTimers();
  }
});

test.each(["child", "stdin event", "stdin throw"])(
  "cleans up the process tree on %s errors before settling",
  async (source) => {
    const child = new FakeChild(4200);
    const error = Object.assign(new Error("transport failed"), { code: "EIO" });
    const processKill = vi.spyOn(process, "kill").mockReturnValue(true);
    try {
      spawnMock.mockImplementationOnce(() => {
        if (source === "stdin throw") {
          child.stdin.end.mockImplementationOnce(() => { throw error; });
        } else {
          queueMicrotask(() => {
            child.emit("spawn");
            const emitter = source === "child" ? child : child.stdin;
            emitter.emit("error", error);
            emitter.emit("error", error);
          });
        }
        return child;
      });
      const result = await run("test", "node -v", 5000, false, false, "test", undefined, {
        cwd: tempDir,
        retries: 2,
      });
      expect(result).toMatchObject({ failureKind: "crash", infraFailure: true, attempts: 1 });
      if (process.platform === "win32") {
        expect(spawnSyncMock).toHaveBeenCalledExactlyOnceWith(
          "taskkill", ["/pid", "4200", "/T", "/F"],
          { timeout: 3000, windowsHide: true },
        );
      } else {
        expect(processKill).toHaveBeenCalledExactlyOnceWith(-4200, "SIGKILL");
      }
    } finally {
      processKill.mockRestore();
    }
  },
);
