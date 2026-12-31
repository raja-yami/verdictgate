import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parsePython } from "../src/scanner/parser/python";
import { lexer } from "../src/scanner/prefilter";
import {
  findDeadAssertionLines,
  isTrivialAssertionCode,
  analyze,
} from "../src/scanner/rules/assertions";

describe("P0-05: Python dead branches (if False: / if 0:)", () => {
  for (const cond of ["False", "0"]) {
    for (const count of [8, 22]) {
      test(`if ${cond}: with ${count} statements before assertion`, () => {
        const padding = Array.from(
          { length: count },
          (_, i) => `        v${i} = ${i}`,
        );
        const lines = [
          "def test_guard():",
          `    if ${cond}:`,
          ...padding,
          "        assert result == 42",
          "    else:",
          "        assert fallback == 1",
          "    assert after_branch == 2",
        ];
        const src = lines.join("\n");
        const dead = findDeadAssertionLines("test_guard.py", src);
        const assertInDeadLine = 2 + count + 1;
        const elseAssertLine = assertInDeadLine + 2;
        const afterAssertLine = elseAssertLine + 1;

        for (let ln = 3; ln <= assertInDeadLine; ln++) {
          expect(dead.has(ln)).toBe(true);
        }
        expect(dead.has(elseAssertLine)).toBe(false);
        expect(dead.has(afterAssertLine)).toBe(false);
      });
    }
  }

  test("inline if False: assert is dead, next line is active", () => {
    const src = [
      "def test_inline():",
      "    if False: assert x == 1",
      "    assert y == 2",
    ].join("\n");
    const dead = findDeadAssertionLines("test_inline.py", src);
    expect(dead.has(2)).toBe(true);
    expect(dead.has(3)).toBe(false);
  });

  test("code after unconditional return in Python is dead, conditional return does not kill outside", () => {
    const src = [
      "def test_ret(flag):",
      "    if flag:",
      "        return 1",
      "    assert active == 1",
      "    return 2",
      "    assert dead_after_ret == 2",
      "def test_next():",
      "    assert next_fn_active == 3",
    ].join("\n");
    const dead = findDeadAssertionLines("test_ret.py", src);
    expect(dead.has(3)).toBe(false);
    expect(dead.has(4)).toBe(false);
    expect(dead.has(5)).toBe(false);
    expect(dead.has(6)).toBe(true);
    expect(dead.has(8)).toBe(false);
  });

  test("comments and strings with if False: or return do not mark code dead", () => {
    const src = [
      "def test_comments():",
      "    # if False:",
      '    s = "if False: return"',
      "    assert real_check == 1",
    ].join("\n");
    const dead = findDeadAssertionLines("test_comments.py", src);
    expect(dead.size).toBe(0);
  });
});

describe("P0-06: JS/TS dead branches (if (false) / if (0))", () => {
  for (const cond of ["false", "0"]) {
    for (const count of [8, 22]) {
      test(`if (${cond}) with ${count} statements before assertion`, () => {
        const padding = Array.from(
          { length: count },
          (_, i) => `  const v${i} = ${i};`,
        );
        const lines = [
          "test('guard', () => {",
          `  if (${cond}) {`,
          ...padding,
          "    expect(result).toBe(42);",
          "  } else {",
          "    expect(fallback).toBe(1);",
          "  }",
          "  expect(afterBranch).toBe(2);",
          "});",
        ];
        const src = lines.join("\n");
        const dead = findDeadAssertionLines("guard.test.ts", src);
        const assertInDeadLine = 2 + count + 1;
        const elseAssertLine = assertInDeadLine + 2;
        const afterAssertLine = elseAssertLine + 2;

        for (let ln = 3; ln <= assertInDeadLine; ln++) {
          expect(dead.has(ln)).toBe(true);
        }
        expect(dead.has(elseAssertLine)).toBe(false);
        expect(dead.has(afterAssertLine)).toBe(false);
      });
    }
  }

  test("single-line if(false){ expect(x).toBe(2) } and braceless if (0)", () => {
    const src = [
      "if(false){ expect(x).toBe(2) }",
      "expect(active1).toBe(1);",
      "if (0)",
      "  expect(y).toBe(3);",
      "expect(active2).toBe(2);",
    ].join("\n");
    const dead = findDeadAssertionLines("a.ts", src);
    expect(dead.has(1)).toBe(true);
    expect(dead.has(2)).toBe(false);
    expect(dead.has(4)).toBe(true);
    expect(dead.has(5)).toBe(false);
  });

  test("code after unconditional return in JS/TS is dead, conditional return does not kill outside", () => {
    const src = [
      "function check(flag: boolean) {",
      "  if (flag) {",
      "    return 1;",
      "  }",
      "  expect(active).toBe(true);",
      "  return 2;",
      "  expect(deadAfterReturn).toBe(false);",
      "}",
      "expect(outside).toBe(1);",
    ].join("\n");
    const dead = findDeadAssertionLines("ret.test.ts", src);
    expect(dead.has(3)).toBe(false);
    expect(dead.has(5)).toBe(false);
    expect(dead.has(6)).toBe(false);
    expect(dead.has(7)).toBe(true);
    expect(dead.has(9)).toBe(false);
  });

  test("comments and strings with if (false) / braces / return are ignored", () => {
    const src = [
      "// if (false) {",
      'const s = "if (false) { return; }";',
      "/* if (0) { */",
      "expect(real).toBe(1);",
      "/* } */",
    ].join("\n");
    const dead = findDeadAssertionLines("comments.test.ts", src);
    expect(dead.size).toBe(0);
  });
});

describe("P0-08 & P0-09: Trivial assertions and Python multiline self.assert*", () => {
  test.each([
    "expect(1).toBeDefined()",
    'expect("a").toBeDefined()',
    "expect(true).toBeDefined()",
    "expect(false).toBeDefined()",
    "expect(null).toBeDefined()",
    "expect(0).toBeDefined()",
    "expect(-3.14).toBeDefined()",
  ])("JS/TS trivial literal toBeDefined: %s", (raw) => {
    expect(isTrivialAssertionCode("a.test.ts", raw)).toBe(true);
    const lexed = lexer(false)(raw);
    const { checks, trivialRows } = analyze([
      {
        file: "a.test.ts",
        line: 1,
        added: true,
        text: raw,
        code: lexed.code,
        literals: lexed.literals,
      },
    ]);
    expect(trivialRows.size).toBe(1);
    const findings = [...checks.values()].flat();
    expect(findings.some((f) => f.rule === "TRIVIAL_ASSERTION")).toBe(true);
  });

  test.each([
    "expect(result).toBeDefined()",
    "expect(undefined).toBeDefined()",
  ])("JS/TS non-trivial toBeDefined: %s", (code) => {
    expect(isTrivialAssertionCode("a.test.ts", code)).toBe(false);
  });

  test("Python self.assertEqual(True, True) single-line and multiline with trailing comma", () => {
    const single = "self.assertEqual(True, True)";
    const multi = "self.assertEqual(\n  True,\n  True,\n)";
    expect(isTrivialAssertionCode("test_a.py", single)).toBe(true);
    expect(isTrivialAssertionCode("test_a.py", multi)).toBe(true);

    const parsedSingle = parsePython(`def test_s(self):\n    ${single}\n`);
    expect(parsedSingle.assertions).toHaveLength(1);
    expect(parsedSingle.assertions[0].trivial).toBe(true);
    expect(parsedSingle.assertions[0].target).toBe("True");
    expect(parsedSingle.assertions[0].rhs).toBe("True");

    const parsedMulti = parsePython(
      "def test_m(self):\n    self.assertEqual(\n        True,\n        True,\n    )\n",
    );
    expect(parsedMulti.assertions).toHaveLength(1);
    expect(parsedMulti.assertions[0].trivial).toBe(true);
    expect(parsedMulti.assertions[0].target).toBe("True");
    expect(parsedMulti.assertions[0].rhs).toBe("True");
    expect(parsedMulti.assertions[0].line).toBe(2);
    expect(parsedMulti.assertions[0].endLine).toBe(5);
  });

  test("Python self.assertEqual with nested commas and trailing comma parses target/rhs accurately", () => {
    const src = [
      "def test_nested(self):",
      "    self.assertEqual(",
      "        compute(1, 2),",
      "        expected(3, 4),",
      "    )",
    ].join("\n");
    const parsed = parsePython(src);
    expect(parsed.assertions).toHaveLength(1);
    expect(parsed.assertions[0].trivial).toBe(false);
    expect(parsed.assertions[0].target).toBe("compute(1, 2)");
    expect(parsed.assertions[0].rhs).toBe("expected(3, 4)");
  });

  test("Python multiline assert triviality", () => {
    const cases: Array<[string, boolean]> = [
      ["assert (\n  True\n)", true],
      ["assert (\n  1 == 1\n)", true],
      ["assert not False", true],
      ['assert "a" == "a"', true],
      ['assert "a" == "b"', false],
      ["assert x == 1", false],
    ];
    for (const [stmt, expected] of cases) {
      const parsed = parsePython(`def test_c():\n    ${stmt.replaceAll("\n", "\n    ")}\n`);
      expect(parsed.assertions).toHaveLength(1);
      expect(parsed.assertions[0].trivial).toBe(expected);
      expect(isTrivialAssertionCode("test_c.py", stmt)).toBe(expected);
    }
  });

  test("Modified and created files use pure LF (0 CR bytes)", () => {
    for (const rel of [
      "src/scanner/parser/python.ts",
      "src/scanner/rules/assertions.ts",
      "tests/paket1-guards.test.ts",
    ]) {
      const buf = readFileSync(resolve(process.cwd(), rel));
      expect(buf.includes(13)).toBe(false);
    }
  });
});
