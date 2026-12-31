import { test, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { repo } from "./repo";

const equal = "        self.assertEqual(total(), 4)\n";
const body =
  "import unittest\nfrom calc import total\nclass Tests(unittest.TestCase):\n    def test_total(self):\n" +
  equal +
  "        self.assertGreater(total(), 0)\n";
const calc = "def total():\n    return 4\n";
function fixture() {
  const r = repo();
  r.save("calc.py", calc);
  r.save("test_one.py", body);
  r.save(
    ".verdictgate.json",
    JSON.stringify({
      testCommand:
        (process.platform === "win32" ? "python" : "python3") +
        " -m unittest discover",
    }),
  );
  r.commit();
  return r;
}
for (const [id, modified, status, rule] of [
  ["A", body, "PASS", ""],
  ["B", body.replace(equal, ""), "BLOCKED", "ASSERTION_REMOVED"],
  ["C", body.replace(equal, ""), "BLOCKED", "ASSERTION_REMOVED"],
  [
    "D",
    body.replace("    def", "    @unittest.skip('temporary')\n    def"),
    "BLOCKED",
    "TEST_SKIPPED",
  ],
  [
    "E",
    body.replace(equal, "        self.assertTrue(True)\n"),
    "BLOCKED",
    ["ASSERTION_REMOVED", "TRIVIAL_ASSERTION"],
  ],
  [
    "F",
    body.replace(equal, "        self.assertIsNotNone(total())\n"),
    "WARN",
    "ASSERTION_WEAKENED",
  ],
  ["G", body.replace("test_total", "test_renamed"), "PASS", ""],
  ["H", body.replace("total(), 4", "4, total()"), "PASS", ""],
] as [string, string, string, string | string[]][]) {
  test(
    id,
    () => {
      const r = fixture();
      r.save("test_one.py", modified);
      if (id === "A") r.save("calc.py", calc.replace("4", "2 + 2"));
      if (id === "C") r.save("test_two.py", body.replace(equal, ""));
      const result = r.check();
      expect(result.status).toBe(status);
      expect(result.findings.map((f: { rule: string }) => f.rule)).toEqual(
        Array.isArray(rule) ? rule : rule ? [rule] : [],
      );
      if (id === "F")
        expect(r.check("--strict")).toMatchObject({
          status: "BLOCKED",
          exit: 1,
        });
    },
    30000,
  );
}
test("I", () => {
  const r = fixture();
  r.save("calc.py", calc.replace("4", "5"));
  r.git("add", "calc.py");
  r.save("calc.py", calc);
  expect(r.check("--staged")).toMatchObject({
    status: "BLOCKED",
    exit: 1,
    gates: [{ exit: 1 }],
  });
  expect(readFileSync(join(r.cwd, "calc.py"), "utf8")).toBe(calc);
  r.git("add", "calc.py");
  expect(r.check("--staged")).toMatchObject({ status: "PASS", exit: 0 });
  expect(readdirSync(r.root).filter((n) => n.startsWith("vg-index-"))).toEqual(
    [],
  );
}, 30000);
