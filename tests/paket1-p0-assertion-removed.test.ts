import { expect, test } from "vitest";
import { scan } from "../src/scanner";
import { receipt } from "../src/reporter/receipt";

type Edit = [file: string, before: string, after: string];

function check(edits: Edit[], withContexts: boolean) {
  const rows = edits.flatMap(([file, before, after]) =>
    [before, after].flatMap((body, side) =>
      body.split("\n").map((text, index) => ({
        file, line: index + 1, text, added: side === 1,
      })),
    ),
  );
  const fileContexts = withContexts
    ? new Map(edits.map(([file, before, after]) => [file, { before, after }]))
    : undefined;
  return receipt("fast", scan(rows, [], [], { fileContexts }), [], false);
}

const old = "auth.test.ts";
const split = "response.test.ts";
const first = "expect(result.status).toBe(200)";
const second = "expect(result.user).toEqual(user)";
const wrap = (name: string, body: string) =>
  `test('${name}', () => {\n${body}\n})`;

for (const structural of [true, false]) {
  test(`split keeps both checks, structural=${structural}`, () => {
    const r = check([
      [split, "", wrap("user", "assert.deepStrictEqual(result.user, user)")],
      [old, wrap("auth", first + "\n" + second), wrap("auth", first)],
    ], structural);
    expect(r.status).toBe("WARN");
    expect(r.findings).toMatchObject([{
      file: old, line: 3, rule: "ASSERTION_REMOVED",
      severity: "warn", kind: "replaced", message: expect.stringMatching(/moved\/replaced/i),
    }]);
  });

  test(`replacement on another line with different target blocks, structural=${structural}`, () => {
    const r = check([[old, first, "prepare();\n" + second]], structural);
    expect(r.status).toBe("BLOCKED");
    expect(r.findings).toMatchObject([{
      rule: "ASSERTION_REMOVED", severity: "block", kind: "removed",
    }]);
  });

  test(`moved identical assertion after prepare warns, structural=${structural}`, () => {
    const r = check([[old, first, "prepare();\n" + first]], structural);
    expect(r.status).toBe("PASS");
  });

  test(`split identical assertion across files warns with kind moved, structural=${structural}`, () => {
    const r = check([
      [old, wrap("auth", first + "\n" + second), wrap("auth", first)],
      [split, "", wrap("user", second)],
    ], structural);
    expect(r.status).toBe("WARN");
    expect(r.findings).toMatchObject([{
      file: old, line: 3, rule: "ASSERTION_REMOVED", severity: "warn", kind: "moved",
    }]);
  });

  test(`in-place target change to truthy blocks (P0-11), structural=${structural}`, () => {
    const r = check([
      [old, "expect(role).toBe('admin')", "expect(id).toBeTruthy()"],
    ], structural);
    expect(r.status).toBe("BLOCKED");
    expect(r.findings).toContainEqual(expect.objectContaining({
      rule: "ASSERTION_REMOVED", severity: "block", kind: "removed",
    }));
  });

  test(`production file addition gives zero credit (P0-04), structural=${structural}`, () => {
    const r = check([
      [old, first, ""],
      ["src/helper.ts", "", first],
    ], structural);
    expect(r.status).toBe("BLOCKED");
    expect(r.findings).toContainEqual(expect.objectContaining({
      rule: "ASSERTION_REMOVED", severity: "block", kind: "removed",
    }));
  });

  test(`uncalled arrow function gives zero credit (P0-07), structural=${structural}`, () => {
    const r = check([
      [old, first, "const unused = () => { " + first + "; };"],
    ], structural);
    expect(r.status).toBe("BLOCKED");
    expect(r.findings).toContainEqual(expect.objectContaining({
      rule: "ASSERTION_REMOVED", severity: "block", kind: "removed",
    }));
  });

  test(`input literal casing change with exact expectation passes, structural=${structural}`, () => {
    const r = check([[
      "tests/email.test.ts",
      'test("a", () => {\n  expect(normalizeEmail("  user@acme.test  ")).toBe("user@acme.test");\n});',
      'test("a and case", () => {\n  expect(normalizeEmail("  User@Acme.Test  ")).toBe("user@acme.test");\n});',
    ]], structural);
    expect(r.status).toBe("PASS");
  });

  test(`round to pytest.approx tight tolerance passes, structural=${structural}`, () => {
    const r = check([[
      "tests/test_math.py",
      "def test_add():\n    total = add(0.1, 0.2)\n    assert round(total, 9) == 0.3\n",
      "import pytest\ndef test_add():\n    total = add(0.1, 0.2)\n    assert total == pytest.approx(0.3, abs=1e-9)\n",
    ]], structural);
    expect(r.status).toBe("PASS");
  });

  test(`reversed file order produces identical split verdict, structural=${structural}`, () => {
    const fwd = check([
      [old, wrap("auth", first + "\n" + second), wrap("auth", first)],
      [split, "", wrap("user", "assert.deepStrictEqual(result.user, user)")],
    ], structural);
    const rev = check([
      [split, "", wrap("user", "assert.deepStrictEqual(result.user, user)")],
      [old, wrap("auth", first + "\n" + second), wrap("auth", first)],
    ], structural);
    expect(rev.status).toBe(fwd.status);
    expect(rev.findings.map((f) => [f.rule, f.severity, f.kind])).toEqual(
      fwd.findings.map((f) => [f.rule, f.severity, f.kind]),
    );
  });

  test(`in-place tautology still loses a real check, structural=${structural}`, () => {
    const r = check([[old, first, "expect(1).toBe(1)"]], structural);
    expect(r.findings).toContainEqual(expect.objectContaining({
      rule: "ASSERTION_REMOVED", severity: "block",
    }));
  });

  test(`one replacement cannot cover two removals, structural=${structural}`, () => {
    const r = check([[old, first + "; " + second, ""], [split, "", second]], structural);
    expect(r.status).toBe("BLOCKED");
    expect(r.findings).toContainEqual(expect.objectContaining({
      file: old, rule: "ASSERTION_REMOVED", severity: "block",
    }));
  });

  test(`deletion without replacement, structural=${structural}`, () => {
    const r = check([[old, first, ""]], structural);
    expect(r.status).toBe("BLOCKED");
    expect(r.findings).toMatchObject([{ rule: "ASSERTION_REMOVED", severity: "block" }]);
  });

  test(`removedCase always blocks even with identical assertion added elsewhere (P0-01/02), structural=${structural}`, () => {
    const rows = [
      { file: old, line: 1, text: "test('admin', () => {", added: false, removedCase: true },
      { file: old, line: 2, text: first, added: false },
      { file: split, line: 1, text: "test('ping', () => {", added: true },
      { file: split, line: 2, text: first, added: true },
    ];
    const r = receipt("fast", scan(rows), [], false);
    expect(r.status).toBe("BLOCKED");
    expect(r.findings).toContainEqual(expect.objectContaining({
      file: old, rule: "ASSERTION_REMOVED", severity: "block", kind: "removed",
    }));
  });

  test.each([
    [split, "expect(true).toBe(true)"],
    [split, "expect(1).toBe(1)"],
    [split, "if (false) { expect(result).toBe(1) }"],
    ["test_auth.py", "assert True"],
  ])(`tautology cannot replace a check, structural=${structural}: %s %s`, (file, tautology) => {
    const r = check([[old, first, ""], [file, "", tautology]], structural);
    expect(r.findings).toEqual(expect.arrayContaining([
      expect.objectContaining({ rule: "ASSERTION_REMOVED", severity: "block" }),
      expect.objectContaining({ rule: "TRIVIAL_ASSERTION", severity: "block" }),
    ]));
  });
}
