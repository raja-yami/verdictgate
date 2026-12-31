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
      severity: "warn", message: expect.stringMatching(/moved\/replaced/i),
    }]);
  });

  test(`replacement on another line, structural=${structural}`, () => {
    const r = check([[old, first, "prepare();\n" + second]], structural);
    expect(r.findings).toMatchObject([{
      rule: "ASSERTION_REMOVED", severity: "warn", message: "Assertion moved/replaced",
    }]);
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
