import { expect, test } from "vitest";
import { json } from "../src/reporter/json-reporter";
import { terminal } from "../src/reporter/terminal-reporter";
import { receipt } from "../src/reporter/receipt";
import { scan } from "../src/scanner";
import { inject } from "../src/adapters/marker-injector";
import { init } from "../src/adapters";
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  readdirSync,
  readFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
test("blocker survives warnings, path and byte budget", () => {
  const file = "packages/web/" + "nested/".repeat(80) + "auth.test.ts";
  const r = receipt(
    "fast",
    scan(
      ["// TODO", "// TODO", "// TODO", "catch {}"].map((text, i) => ({
        file,
        text,
        line: i + 1,
        added: true,
      })),
    ),
    [],
    false,
  );
  const output = json(r);
  expect(Buffer.byteLength(output)).toBeLessThanOrEqual(768);
  const first = JSON.parse(output).findings[0];
  expect(first.rule).toBe("EMPTY_CATCH");
  expect(first.file).toMatch(/^packages\/web\/.*\.\.\..*auth.test.ts$/);
  expect(terminal(r)).toContain("auth.test.ts");
  expect(terminal(r).indexOf("EMPTY_CATCH")).toBeLessThan(
    terminal(r).indexOf("TODO_ADDED"),
  );
});
test("stable schema even on long errors", () => {
  const output = json(
    receipt("no-exec", [], [], false, "界".repeat(200), 0, true),
  );
  expect(Buffer.byteLength(output)).toBeLessThanOrEqual(768);
  expect(JSON.parse(output)).toMatchObject({
    status: "ERROR",
    schemaVersion: 1,
    mode: "no-exec",
    summary: { blockers: 0, warnings: 0, gatesFailed: 0, gatesPassed: 0 },
    findings: [],
    gates: [],
    omitted: 0,
  });
});
test("gate failures survive truncation", () => {
  const r = receipt(
    "full",
    scan(
      Array.from({ length: 30 }, (_, line) => ({
        file: "a.ts",
        text: "// TODO",
        line,
        added: true,
      })),
    ),
    [{ name: "test", exit: 1, error: "界".repeat(200), durationMs: 57 }],
    false,
  );
  expect(JSON.parse(json(r)).gates[0].exit).toBe(1);
  expect(terminal(r)).toContain("57ms");
});
test.each(["~~~", "\x60\x60\x60"])("ignore examples in %s", (fence) => {
  const example =
    fence +
    "md\n<!-- verdictgate:start -->\nsample\n<!-- verdictgate:end -->\n" +
    fence +
    "\n";
  const block = "<!-- verdictgate:start -->\nreal\n<!-- verdictgate:end -->";
  expect(inject(example, block)).toBe(example + block + "\n");
  expect(() => inject(block + "\n" + block, block)).toThrow();
});
test("rollback restores originals and removes created directories", () => {
  const prior = process.cwd(),
    dir = mkdtempSync(join(tmpdir(), "rollback-"));
  try {
    process.chdir(dir);
    writeFileSync("AGENTS.md", "user");
    expect(() =>
      init(new Set(["--all"]), (path, data, options) => {
        if (path === "CLAUDE.md") throw Error("write failure");
        writeFileSync(path, data, options);
      }),
    ).toThrow("write failure");
    expect(readdirSync(".")).toEqual(["AGENTS.md"]);
    expect(readFileSync("AGENTS.md", "utf8")).toBe("user");
  } finally {
    process.chdir(prior);
    rmSync(dir, { recursive: true, force: true });
  }
});
test("terminal shows unique evidence beyond the JSON budget", () => {
  const findings = scan(
    Array.from({ length: 25 }, (_, i) => ({
      file: "a.ts",
      text: "catch {}",
      line: i + 1,
      added: true,
    })),
  );
  const r = receipt("fast", findings, [], false);
  expect(JSON.parse(json(r)).omitted).toBeGreaterThan(0);
  expect(terminal(r)).toContain("a.ts:25");
});
