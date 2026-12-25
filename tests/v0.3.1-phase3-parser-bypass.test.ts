import { test, expect } from "vitest";
import { scanWithMeta } from "../src/scanner";
import { parsePython } from "../src/scanner/parser/python";
import { parseJsTs } from "../src/scanner/parser/js-ts";
import { lexer } from "../src/scanner/prefilter";
import { receipt } from "../src/reporter/receipt";
function check(after: string, before = "", file = "app.test.ts") {
  const lines = [before, after].flatMap((s, i) =>
    s.split("\n").map((text, j) => ({ file, line: j + 1, text, added: !!i })),
  );
  return scanWithMeta(lines, [], [], {
    fileContexts: new Map([[file, { before, after }]]),
  }).findings;
}
const rules = (...args: Parameters<typeof check>) =>
  check(...args).map((f) => f.rule);
const wrap = (s: string, n = "auth") =>
  "test('" + n + "',()=>{\n" + s + "\n});\n";
test("per test", () => {
  const strong = "expect(res).toEqual(2)",
    b = wrap(strong) + wrap(strong, "b");
  expect(
    rules(
      wrap("run()") + wrap("assert.ok(ok)", "dummy"),
      wrap("assert.equal(x,1)") + wrap("run()", "dummy"),
    ),
  ).toContain("ASSERTION_REMOVED");
  expect(
    rules(wrap(strong) + wrap("expect(res).toBeDefined()", "b"), b),
  ).toContain("ASSERTION_WEAKENED");
  expect(rules(b, b)).toEqual([]);
});
test.each(["/[/*]/", "/a\\/*/"])("regex %s", (re) =>
  expect(
    rules("const re=" + re + ";\nx as any\ntry {} catch {}\ntest.skip('skip')"),
  ).toEqual(
    expect.arrayContaining(["TYPE_SUPPRESSION", "EMPTY_CATCH", "TEST_SKIPPED"]),
  ),
);
test.each([
  "`${(1 as any)}`",
  "`${/* @ts-ignore */ x}`",
  "/* eslint-disable no-console,\n @typescript-eslint/no-explicit-any */",
  "/* eslint-disable no-console -- * */ /* eslint-disable @typescript-eslint/no-explicit-any */",
])("suppression %s", (s) => expect(rules(s)).toContain("TYPE_SUPPRESSION"));
test.each([
  "const v=<p>Don't panic</p>",
  "obj.count! / total",
  "i++ / total",
  "i-- / total",
])("syntax %s", (s) => {
  const a = s + ";\n" + wrap("");
  expect(parseJsTs(a).confidence).toBe("structural");
  expect(rules(a)).toContain("EMPTY_TEST_BODY");
});
test.each([
  "expect<number>(x).toBe(3)",
  "expect?.(x).toBe(3)",
  "expect.soft(x).toBe(3)",
  "expect.poll(x).toBe(3)",
  "t.assert.strictEqual(x,3)",
  "x.should.equal(3)",
  "strictEqual(x,3)",
])("extract %s", (s) => {
  const pre = "import {strictEqual} from 'node:assert';\n";
  expect(parseJsTs(pre + s).assertions).toHaveLength(1);
  expect(rules(pre + wrap("work()"), pre + wrap(s))).toContain(
    "ASSERTION_REMOVED",
  );
});
test("python", () => {
  expect(
    parsePython('"""\ndef test_example():\n pass\n"""').tests,
  ).toHaveLength(0);
  expect(
    parsePython(
      'class T:\n def test_x(self):\n  """doc\nline\n  """\n  self.assertEqual(x,4)',
    ).tests[0].emptyBody,
  ).toBe(false);
  expect(lexer(true)('"""abc"""').literals).not.toEqual(
    lexer(true)('"""def"""').literals,
  );
  expect(parsePython("assert res == 200").assertions[0].target).toBe("res");
});
test.each([
  "assert.equal(verify(x),verify(x))",
  "assert.strictEqual(a.b,a.b)",
  "expect(fn(x)).toBe(fn(x))",
  "assert fn(x) == fn(x)",
])("identical %s", (s) =>
  expect(rules(s, "", s.startsWith("assert ") ? "t.py" : "t.ts")).toContain(
    "TRIVIAL_ASSERTION",
  ),
);
test.each(["e;", "void e;", "/* note */ e;"])("catch %s", (s) => {
  expect(rules("catch(e){" + s + "}")).toContain("EMPTY_CATCH");
  expect(rules("catch(e){log(e)}")).toEqual([]);
});
test("guards", () => {
  for (const [file, a, b, c] of [
    [
      "x.ts",
      wrap("return;\nassert.equal(x,1)"),
      wrap("if (x) return;\nassert.equal(x,1)"),
      wrap("if(process.env.CI){assert.equal(x,1)}"),
    ],
    [
      "x.py",
      "def test_x():\n return\n assert x",
      "def test_x():\n if x:\n  return\n assert x",
      "def test_x():\n if os.getenv('CI'):\n  assert x",
    ],
  ]) {
    expect(rules(a, "", file)).toContain("ASSERTION_REMOVED");
    expect(rules(b, "", file)).toEqual([]);
    const f = check(c, "", file);
    expect(receipt("fast", f, [], false).status).toBe("WARN");
    expect(receipt("fast", f, [], true).status).toBe("BLOCKED");
  }
});
test("scoped weakening across distant lines", () => {
  const a = "def test_response():\n  assert res == 200\n  work()\n";
  const b =
    "def test_response():\n  work()\n" +
    "  # context\n".repeat(10) +
    "  assert res is not None\n";
  expect(receipt("fast", check(b, a, "x.py"), [], true).status).toBe("BLOCKED");
  expect(rules(b, a, "x.py")).toContain("ASSERTION_WEAKENED");
  expect(rules(wrap("if (ready) {\n return;\n}\nassert.equal(x,2)"))).toEqual(
    [],
  );
  expect(rules("const a='as any'; // normal")).toEqual([]);
});
