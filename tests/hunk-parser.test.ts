import { test, expect } from "vitest";
import { readFileSync } from "node:fs";
import { parse } from "../src/git/hunk-parser";
test("old and new offsets reset per hunk", () => {
  const rows = parse(readFileSync("tests/fixtures/sample.diff", "utf8"));
  expect(rows.map((r) => [r.line, r.added])).toEqual([
    [5, false],
    [6, false],
    [5, true],
    [10, true],
    [11, true],
  ]);
  expect(rows[0].file).toBe("lib file.ts");
});
test("Windows and CRLF", () => {
  expect(
    parse("--- /dev/null\r\n+++ b/src\\a.py\r\n@@ -0,0 +1 @@\r\n+pass\r\n")[0],
  ).toEqual({ file: "src/a.py", added: true, line: 1, text: "pass" });
});
