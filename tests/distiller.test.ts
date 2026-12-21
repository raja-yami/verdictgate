import { test, expect } from "vitest";
import { distill } from "../src/reporter/distiller";
import { json } from "../src/reporter/json-reporter";
import { terminal } from "../src/reporter/terminal-reporter";
import type { Receipt } from "../src/types";
test("strip and deduplicate", () =>
  expect(distill("\x1b[31mError\x1b[0m\n at fn\nError")).toBe("Error"));
test("receipt bound", () => {
  const r: Receipt = {
    status: "BLOCKED",
    findings: Array(50).fill({
      file: "a".repeat(200),
      line: 1,
      rule: "TEST_SKIPPED",
    }),
    gates: [{ name: "test", exit: 1, error: distill("x".repeat(10000)) }],
  };
  expect(JSON.parse(json(r)).gates[0].exit).toBe(1);
  for (const s of [json(r), terminal(r)])
    expect(Buffer.byteLength(s)).toBeLessThan(400);
});
