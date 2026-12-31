import { test, expect } from "vitest";
import { scan } from "../src/scanner";
function run(file: string, after: string, before = "") {
  return scan(
    [before, after].flatMap((s, i) =>
      s.split("\n").map((text, line) => ({ file, text, line, added: i === 1 })),
    ),
  );
}
for (const [file, examples] of Object.entries({
  "a.py": [
    "assert True",
    "assert not False",
    "assert 1 == 1",
    'assert "a" == "a"',
    "self.assertTrue(True)",
    "self.assertFalse(False)",
    "self.assertEqual(1, 1)",
    'self.assertEqual("x","x")',
    "self.assertIs(None,None)",
    "self.assertIsNotNone(1)",
  ],
  "a.ts": [
    "expect(true).toBe(true)",
    "expect(true).toBeTruthy()",
    "expect(false).toBeFalsy()",
    "expect(1).toBe(1)",
    'expect("a").toEqual("a")',
    "assert(true)",
    "assert.strictEqual(1, 1)",
    "assert.equal(2,2)",
  ],
}))
  test.each(examples)("literal %s", (s) =>
    expect(run(file, s)).toMatchObject([{ rule: "TRIVIAL_ASSERTION" }]),
  );
test.each([
  ["a.py", "assert x == 3", "assert x is not None"],
  ["a.py", "self.assertGreater(total(),0)", "self.assertTrue(total())"],
  [
    "a.js",
    "assert.deepStrictEqual(f(a,b),value)",
    "expect(f(a,b)).toBeDefined()",
  ],
  ["a.ts", "expect(a).toStrictEqual(b)", "expect(a).not.toBeNull()"],
  ["a.ts", "expect(a).toEqual(1)", "expect(a).toBeTruthy()"],
])("shallow %s %s", (file, before, after) =>
  expect(run(file, after, before)).toMatchObject([
    { rule: "ASSERTION_WEAKENED", before, after },
  ]),
);
test.each([
  ["a.py", "self.assertEqual(a,True)", "self.assertTrue(a)"],
  ["a.py", "assert x == 2", "assert x == 2\nassert x is not None"],
  ["a.py", "", "# assert True\n'''\nassert True\n'''"],
  ["a.ts", "", "/*\nassert(true)\n*/\nexpect('a').toEqual('b')"],
])("control %s %s", (file, before, after) =>
  expect(run(file, after, before)).toEqual([]),
);
test("target change assert x == 2 -> assert y == 2 is not weakening/trivial and flags ASSERTION_REMOVED", () => {
  expect(run("a.py", "assert y == 2", "assert x == 2")).toMatchObject([
    { rule: "ASSERTION_REMOVED", severity: "block", kind: "removed" },
  ]);
});
