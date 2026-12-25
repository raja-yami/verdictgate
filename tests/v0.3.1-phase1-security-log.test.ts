import { test, expect } from "vitest";
import { repo } from "./repo";
import { isSafeRelativePath } from "../src/config";
import { capture } from "../src/gate/log";
import { parseJunit, parseTap } from "../src/gate/parsers";
import { join } from "node:path";
import { mkdirSync, symlinkSync, existsSync } from "node:fs";
test("case variant", () => {
  const r = repo();
  r.save(".VerdictGate.json", "{}");
  r.save("package.json", '{"scripts":{"test":"node -v"}}');
  expect(r.check().gates).toEqual([]);
});
test("windows paths", () => {
  expect(isSafeRelativePath("inside\\file")).toBe(true);
  for (const p of ["\\Outside\\x", "\\\\127.0.0.1\\share\\x", "../a"])
    expect(isSafeRelativePath(p)).toBe(false);
});
test("repository boundaries", () => {
  const r = repo();
  const out = join(r.root, "outside");
  mkdirSync(out);
  symlinkSync(out, join(r.cwd, "link"), "junction");
  r.save(
    "runner.cjs",
    "process.stdout.write('TAP version 13\\nok 1 - real\\n1..1\\n')",
  );
  for (const prop of ["reportPath", "cwd", "manifest"]) {
    const gate = {
      name: "g",
      category: "test",
      cmd: "node runner.cjs",
      reportFormat: "tap",
      ...(prop === "manifest"
        ? {}
        : { [prop]: prop === "cwd" ? "link" : "link/report" }),
    };
    r.save(
      "../cfg",
      JSON.stringify({ gates: [gate], manifest: { path: "link/baseline" } }),
    );
    expect(r.cli("manifest", "update", "--config", "../cfg").status).toBe(2);
    expect(existsSync(join(out, "baseline"))).toBe(false);
  }
}, 30000);
test("boundary", () => {
  const c = capture();
  const s = "TAP version 13\n# " + "a".repeat(24553) + "\nnot ok 725 - bad\n";
  c.record(0, s);
  const v = c.finish();
  expect(v.log).toBe(s);
  expect(parseTap(v.log)?.testsFailed).toBe(1);
  expect(v.truncated).toBe(false);
});
test("entity range", () =>
  expect(
    parseJunit('<testsuite><testcase name="&#x110000;"/></testsuite>')
      ?.testsRan,
  ).toBe(1));
test.each([false, true])("TAP truncation %s", (big) => {
  const r = repo();
  r.save(
    "../cfg",
    JSON.stringify({
      gates: [
        {
          name: "g",
          cmd: "node runner.cjs",
          category: "test",
          reportFormat: "tap",
        },
      ],
    }),
  );
  const log =
    "TAP version 13\nok 1 - works\n# is not recognized as an internal or external command\n" +
    (big
      ? "# " +
        "x".repeat(40000) +
        "\nnot ok 800 - bad\n# " +
        "x".repeat(60000) +
        "\n"
      : "") +
    "1..1\n";
  r.save("runner.cjs", "process.stdout.write(" + JSON.stringify(log) + ")");
  const o = r.check("--all-findings", "--config", "../cfg");
  if (big) expect(o.gates[0].error).toBe("PARTIAL_TEST_OUTPUT");
  else expect(o.status).toBe("PASS");
});
