import { test, expect } from "vitest";
import { scan } from "../src/scanner";
const cases: [string, string, string?, boolean?][] = [
  ['it.skip("x")', "TEST_SKIPPED"],
  ['xit("x")', "TEST_SKIPPED"],
  ['test.only("x")', "TEST_SKIPPED"],
  ["@pytest.mark.skip", "TEST_SKIPPED", "a.py"],
  ["pytest.skip()", "TEST_SKIPPED", "a.py"],
  ["expect(x).toBe(1)", "ASSERTION_REMOVED", "a.ts", false],
  ["assert x", "ASSERTION_REMOVED", "a.py", false],
  ["catch {}", "EMPTY_CATCH"],
  ["catch(e) { return [] }", "EMPTY_CATCH"],
  ["catch {\n// ignore\n}", "EMPTY_CATCH"],
  ["except Exception:\n pass", "EMPTY_CATCH", "a.py"],
  ["const x = y as any", "TYPE_SUPPRESSION"],
  ["// @ts-ignore", "TYPE_SUPPRESSION"],
  ["x=1 # type: ignore", "TYPE_SUPPRESSION", "a.py"],
  ["x=1 # noqa", "TYPE_SUPPRESSION", "a.py"],
  ["const mockUsers = []", "HARDCODED_MOCK_IN_PROD"],
  ["// TODO fix", "TODO_ADDED"],
  ["console.log(1)", "CONSOLE_DEBUG_LEFT"],
  ["console.debug(1)", "CONSOLE_DEBUG_LEFT"],
  ['"strict":false', "CONFIG_WEAKENED", "tsconfig.json"],
  ['"a":"off"', "CONFIG_WEAKENED", ".eslintrc.json"],
  ["{}", "VERDICTGATE_TAMPERED", ".verdictgate.json"],
  [
    "<!-- verdictgate:start -->\nverdictgate",
    "VERDICTGATE_TAMPERED",
    "AGENTS.md",
    false,
  ],
  ['// it.skip("x")', ""],
  ['const s="catch {}"', ""],
  ['"// @ts-ignore"', ""],
  ["# assert False", "", "a.py"],
  ["catch (e) { throw e }", ""],
  ["except:\n raise", "", "a.py"],
  ["const mockUsers=[]", "", "api.test.ts"],
  ["console.log(1)", "", "tests/fixtures/x.ts"],
  ["assert ok", "", "a.py"],
  ['it.skip("x")', "", "notes.md"],
  ['test("x")', ""],
  ['it.skip("x")', "", "a.ts", false],
];
test.each(cases)("%s -> %s", (input, rule, file = "a.ts", added = true) => {
  const hits = scan(
    input.split("\n").map((text, i) => ({ text, line: i + 1, file, added })),
    ["tests/fixtures/**"],
  );
  expect(hits.map((h) => h.rule)).toEqual(rule ? [rule] : []);
});
test.each([
  ["a.ts", '/*\ntest.only("demo")\ntry {} catch {}\nconsole.log(1)\n*/', true],
  ["a.py", '"""\ntest.only()\nconsole.log(1)\n"""', true],
  ["a.py", "'''\ntry {} catch {}\n'''", true],
  ["a.ts", "const mockup = render()", true],
  ["a.ts", "const mockUsers = users", true],
  ["a.ts", "const assertionCount = 1", false],
  ["eslint-guide.md", "count: 0", true],
  ["AGENTS.md", "We use VerdictGate", false],
  ["AGENTS.md", "verdictgate", false],
] as const)("clean %s %s", (file, input, added) => {
  expect(
    scan(
      input.split("\n").map((text, i) => ({ file, line: i + 1, text, added })),
    ),
  ).toEqual([]);
});
