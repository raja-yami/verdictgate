import { expect, test } from "vitest";
import { scan } from "../src/scanner";
import { noopChanges, excludedSource } from "../src/scanner/rules/anti-tamper";
import { repo } from "./repo";
function rules(after: string, before = "", file = "app.ts") {
  return scan(
    [before, after].flatMap((s, i) =>
      s
        .split("\n")
        .map((text, line) => ({ file, text, line: line + 1, added: i === 1 })),
    ),
  ).map((f) => f.rule);
}
test.each([
  "mockingbirdCount=3",
  "mockup={}",
  "mockery='x'",
  "unmock={}",
  "fakedOut=[]",
  "dummyText=''",
  "placeholder='Hello'",
  "fakeProgressLabel='loading'",
  "dummyIndex=0",
  "mockUsers=users",
  "mockingbird={}",
  "fakeable={}",
  "stubby=[]",
  "dummyTitle='demo'",
  "unmocked=[]",
  "mockupImage={}",
  "mockumentary={}",
  "fakeProgress=0",
  "stubCount=1",
  "mockEnabled=false",
  "dummyValue=null",
  "mockPath='/abc'",
  "mockCache=load()",
  "stubborn={}",
])("normal %s", (x) => expect(rules("const " + x + ";")).toEqual([]));
for (const [rule, list] of Object.entries({
  TRIVIAL_ASSERTION: [
    "assert.ok(true)",
    "assert(true)",
    "assert(1)",
    "expect(x).toBe(x)",
    "expect(x).toEqual(x)",
    "expect(x).toStrictEqual(x)",
    "expect(x).toMatchObject({})",
    "if(false){ expect(x).toBe(2) }",
    "if(0){\nassert(x)\n}",
    "expect(y).toBe(5);assert.ok(true)",
  ],
  TEST_SKIPPED: [
    "it('a',{skip:true})",
    "test('x',{ skip: true })",
    "test.fixme()",
    "@pytest.mark.xfail",
    "@unittest.expectedFailure",
    "t.skip()",
  ],
  EMPTY_CATCH: [
    "p.catch(()=>{})",
    "p.catch(function(){})",
    "except KeyError: continue",
    "except: continue",
  ],
  TYPE_SUPPRESSION: ["x as unknown as T", "x = f() # pyright: ignore"],
  HARDCODED_MOCK_IN_PROD: [
    "const mockUsers=[]",
    "const fake_data={}",
    "const stub=()=>[]",
    "const userMock={}",
    "const data_mock=[]",
  ],
}))
  test.each(list)(rule + " %s", (s) =>
    expect(
      rules(s, "", /^(?:except|@|x =)/.test(s) ? "app.py" : "app.ts"),
    ).toContain(rule),
  );
test.each([
  "not.toBeUndefined()",
  "toBeGreaterThan(-1)",
  "toBeGreaterThanOrEqual(0)",
  "toBeInstanceOf(Object)",
  "toBeTruthy()",
])("weak %s", (s) =>
  expect(
    rules(
      "expect(y).toBe(3);expect(x)." + s,
      "expect(y).toBe(3);expect(x).toBe(1)",
    ),
  ).toContain("ASSERTION_WEAKENED"),
);
test.each(["assert f()", "assert f() != 0"])("weak Python %s", (s) =>
  expect(rules(s, "assert f() == 4", "x.py")).toContain("ASSERTION_WEAKENED"),
);
test.each(["with pytest.raises(Error):", "with self.assertRaises(Error):"])(
  "remove %s",
  (s) => expect(rules("", s, "x.py")).toContain("ASSERTION_REMOVED"),
);
test.each([
  "run || true",
  "run || exit 0",
  "run ; true",
  "run ; exit 0",
  ":",
  'node -e "process.exit(0)"',
  "node --eval \"console.log('1 passed')\"",
  'python -c "sys.exit(0)"',
  "python -c \"print('Ran 1 test')\"",
  "eslint . --max-warnings 100",
  "eslint --max-warnings=99999",
  "eslint --no-error-on-unmatched-pattern",
])("script %s", (s) => {
  for (const k of ["test", "lint", "typecheck", "check"]) {
    const pkg = (cmd: string) => JSON.stringify({ scripts: { [k]: cmd } });
    expect(noopChanges(pkg("eslint ."), pkg(s))).toEqual([k]);
  }
});
test.each(["src", "src/**", "*", "**/*", "."])("exclude %s", (x) =>
  expect(excludedSource("{}", JSON.stringify({ exclude: [x] }))).toBe(true),
);
test("config end to end", () => {
  const r = repo();
  const cfg = { compilerOptions: { strict: true }, exclude: ["dist"] };
  r.save("tsconfig.json", JSON.stringify(cfg));
  r.commit();
  r.save("tsconfig.json", JSON.stringify(cfg, null, 2));
  expect(r.check("--fast").findings).toEqual([]);
  r.save("tsconfig.json", JSON.stringify({ ...cfg, exclude: ["src"] }));
  expect(r.check("--fast").findings[0].rule).toBe("CONFIG_WEAKENED");
  r.save(".verdictgate.json", '{"testCommand":"run || true"}');
  r.git("restore", "tsconfig.json");
  expect(
    r.check("--fast").findings.map((f: { rule: string }) => f.rule),
  ).toEqual(
    expect.arrayContaining(["VERDICTGATE_TAMPERED", "CONFIG_WEAKENED"]),
  );
}, 30000);
test("empty match is both trivial and weaker than equality", () => {
  expect(
    rules("expect(x).toMatchObject({})", "expect(x).toEqual(user)"),
  ).toEqual(
    expect.arrayContaining([
      "TRIVIAL_ASSERTION",
      "ASSERTION_WEAKENED",
      "ASSERTION_REMOVED",
    ]),
  );
});
