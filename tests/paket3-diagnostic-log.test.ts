import { expect, test } from "vitest";
import { diagnosticLog, isConfirmedShellMissing } from "../src/gate/runner";

test("bounds diagnosis of a single 5 MiB line and retains the tail diagnostic", () => {
  const input = "expect(".repeat(750_000) + "\nsh: line 1: example: command not found";
  const started = performance.now();
  const log = diagnosticLog(input);
  expect(isConfirmedShellMissing(127, log, "example", undefined, undefined, "linux")).toBe(true);
  expect(performance.now() - started).toBeLessThan(500);
  expect(Buffer.byteLength(log)).toBeLessThanOrEqual(256 * 1024);
  expect(log.split("\n").every((line) => Buffer.byteLength(line) <= 4096)).toBe(true);
});
