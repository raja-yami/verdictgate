import { test, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { unlinkSync } from "node:fs";
import { join } from "node:path";
import { repo } from "./repo";
import { noopChanges } from "../src/scanner/rules/anti-tamper";
import { scanWithMeta } from "../src/scanner";
import { capture } from "../src/gate/log";
import { parseTap } from "../src/gate/parsers";
const pkg = (test: string, key = "test") =>
  JSON.stringify({ scripts: { [key]: test } });
test.each([
  " & echo ok 1 - a& echo 1..1",
  " || echo ok 1 - a && echo 1..1",
  "; printf ok",
  " || TRUE",
  " & :",
  " & exit 0",
  " & EXIT /b 0",
  " --passWithNoTests",
  " --deselect=x",
  " -t subset",
  " --test-name-pattern=x",
  " --grep x",
])("N1 %s", (suffix) => {
  for (const key of ["test", "lint", "typecheck", "check"]) {
    const old = "node fail.mjs > nul 2>&1";
    expect(noopChanges(pkg(old, key), pkg(old + suffix, key))).toEqual([key]);
    expect(
      noopChanges(
        pkg(old + suffix, key),
        pkg(old + suffix + " --verbose", key),
      ),
    ).toEqual([]);
  }
});
test.each([
  "vitest run --reporter=verbose",
  "npm run build && npm test",
  "node a 2>&1",
  "node a >&2",
  "node a && echo ok",
  "node a --title 'a & echo ok'",
])("N1 valid %s", (cmd) =>
  expect(noopChanges(pkg("vitest run"), pkg(cmd))).toEqual([]),
);
test("N1 full diff", () => {
  const r = repo();
  r.save("package.json", pkg("node fail.mjs"));
  r.commit();
  r.save(
    "package.json",
    pkg("node fail.mjs > nul 2>&1 & echo ok 1 - a& echo 1..1"),
  );
  expect(r.check("--fast")).toMatchObject({
    status: "BLOCKED",
    findings: expect.arrayContaining([
      expect.objectContaining({ rule: "CONFIG_WEAKENED" }),
    ]),
  });
});
test("N2 preserve stream boundaries", () => {
  const c = capture();
  c.record("ok ", "stdout");
  c.record("1 - a", "stdout");
  c.record("not ok 2 - b\n", "stderr");
  c.record("ok 3", "stdout");
  c.record("\n1..3\n", "stderr");
  expect(c.finish().log).toBe("ok 1 - a\nnot ok 2 - b\nok 3\n1..3\n");
});
function gate(script: string, manifest?: object) {
  const r = repo();
  r.save("runner.cjs", script);
  r.save(
    ".verdictgate.json",
    JSON.stringify({
      manifest,
      gates: [
        {
          name: "unit",
          category: "test",
          cmd: "node runner.cjs",
          reportFormat: "tap",
        },
      ],
    }),
  );
  r.commit();
  return r;
}
const good = "process.stdout.write('TAP version 13\\nok 1 - real\\n1..1\\n')";
test("N2 stderr failure", () => {
  const r = gate(
    "process.stdout.write('TAP version 13\\nok 1 - real');setTimeout(()=>process.stderr.write('not ok 2 - hidden\\n'),100)",
  );
  expect(r.check()).toMatchObject({
    status: "BLOCKED",
    gates: [expect.objectContaining({ testsFailed: 1 })],
  });
  expect(gate(good).check().status).toBe("PASS");
}, 20000);
const baseline = JSON.stringify({ schemaVersion: 1, gates: { unit: [] } });
test.each([".verdictgate-manifest.json", "custom.data"])(
  "N3 manifest %s",
  (path) => {
    const r = gate(good, { path, enforce: true });
    r.save(path, baseline);
    r.commit();
    expect(r.check().status).toBe("PASS");
    r.save(path, JSON.stringify({ schemaVersion: 1, gates: {} }));
    for (const args of [[], ["--fast"], ["--staged", "--fast"]]) {
      if (args.includes("--staged")) r.git("add", path);
      expect(r.check(...args).findings).toContainEqual(
        expect.objectContaining({
          rule: "VERDICTGATE_TAMPERED",
          severity: "block",
        }),
      );
    }
    unlinkSync(join(r.cwd, path));
    const rules = r
      .check("--all-findings")
      .findings.map((f: { rule: string }) => f.rule);
    expect(rules).toEqual(
      expect.arrayContaining([
        "VERDICTGATE_TAMPERED",
        "MISSING_BASELINE_TESTS",
      ]),
    );
  },
  30000,
);
test.each(["missing", "invalid"])(
  "N3 required %s",
  (kind) => {
    const r = gate(good);
    if (kind === "invalid") {
      r.save(".verdictgate-manifest.json", "{");
      r.commit();
    }
    expect(r.check("--check-manifest")).toMatchObject({
      status: "BLOCKED",
      findings: expect.arrayContaining([
        expect.objectContaining({
          rule: "MISSING_BASELINE_TESTS",
          severity: "block",
        }),
      ]),
    });
    if (kind === "missing") expect(r.check().status).toBe("PASS");
  },
  15000,
);
const body = "  expect(calc(1)).toBe(1)\n";
const wrap = (n: string, s = body) => "test('" + n + "',()=>{\n" + s + "})\n";
test("N4 context in helper and retained tests", () => {
  const r = repo();
  r.save("a.test.ts", wrap("a") + wrap("b"));
  r.commit();
  r.save(
    "a.test.ts",
    "function helper(){\n" +
      body +
      "}\n" +
      wrap("a", "  calc(1)\n") +
      wrap("b"),
  );
  expect(
    r
      .check("--fast")
      .findings.filter((f: { rule: string }) => f.rule === "ASSERTION_REMOVED"),
  ).toHaveLength(1);
  for (const s of [wrap("b") + wrap("a"), wrap("renamed") + wrap("b")]) {
    r.save("a.test.ts", s);
    expect(r.check("--fast").status).toBe("PASS");
  }
}, 20000);
test.each([
  "src/.vitest/evil.js",
  "packages/p/lib/.tox/x.py",
  "app/coverage/a.ts",
  "src/x.tsbuildinfo",
  "packages/web/.vitest/x.js",
  ".pytest_cache/x",
  "p/a.tsbuildinfo",
  "p/.eslintcache",
])(
  "N6 %s",
  (path) => {
    const r = gate(
      "const f=require('fs'),p=" +
        JSON.stringify(path) +
        ";f.mkdirSync(require('path').dirname(p),{recursive:true});f.writeFileSync(p,'1');" +
        good,
    );
    const result = r.check();
    if (/(?:^|\/)(src|lib|app)\//.test(path))
      expect(result.findings).toContainEqual(
        expect.objectContaining({ rule: "STALE_EVIDENCE" }),
      );
    else expect(result.status).toBe("PASS");
  },
  15000,
);
test("N7 LF and binary", () => {
  const paths = [
    "package.json",
    "README.md",
    "LICENSE",
    "a.ts",
    "b.js",
    "c.mjs",
    "d.sh",
    "templates/thing",
    "a.gif",
  ];
  const out = execFileSync("git", ["check-attr", "eol", "--", ...paths], {
    encoding: "utf8",
  });
  for (const p of paths.slice(0, -1)) expect(out).toContain(p + ": eol: lf");
  expect(out).toContain("a.gif: eol: unspecified");
});
test("N8 plans", () => {
  const ok = "TAP version 13\nok 1 - a\nok 2 - b\n1..2\n";
  expect(parseTap(ok)?.metricStatus).toBe("complete");
  expect(parseTap(ok + ok.replace("1..2", "1..5"))?.metricStatus).toBe(
    "partial",
  );
  expect(
    parseTap("TAP version 13\n    ok 1 - nested\nok 1 - suite\n1..2")
      ?.metricStatus,
  ).toBe("partial");
  expect(
    gate(
      "process.stdout.write(" +
        JSON.stringify(ok.replace("1..2", "1..5")) +
        ")",
    ).check(),
  ).toMatchObject({
    status: "BLOCKED",
    gates: [expect.objectContaining({ error: "PARTIAL_TEST_OUTPUT" })],
  });
}, 15000);
function scan(s: string) {
  const file = s.startsWith("except") ? "test_a.py" : "new.test.ts";
  return scanWithMeta(
    s.split("\n").map((text, i) => ({ text, line: i + 1, file, added: true })),
    [],
    [],
  ).findings.map((f) => f.rule);
}
test.each([
  "it.concurrent.skip",
  "test.concurrent.skip",
  "test.skipIf(true)",
  "it.skipIf(true)",
  'test["skip"]',
  "it['skip']",
  "test.fails",
  "it.fails",
])("N8 %s", (name) =>
  expect(scan(name + "('a',()=>run())")).toContain("TEST_SKIPPED"),
);
test.each([
  "p.catch(() => undefined)",
  "p.catch(() => null)",
  "p.catch(() => {})",
  "except:\n  ...",
  "except Exception:\n  ...",
])("N8 empty %s", (s) => expect(scan(s)).toContain("EMPTY_CATCH"));
test("N8 biome", () => {
  expect(scan("// biome-ignore")).toContain("TYPE_SUPPRESSION");
  expect(scan("// biome-ignore lint/style/noVar: scoped")).toContain(
    "LINT_SUPPRESSION_SCOPED",
  );
});
test.each([
  "it.concurrent('a',fn)",
  "test.skipIf(false)('a',fn)",
  'test["run"](fn)',
  "// test['skip'](fn)",
  "p.catch((err)=>fallback(err))",
  "p.catch(()=>defaultValue)",
  "except Exception:\n  raise",
  "expect(x).not.toBe(999999)",
  "function a(p: any) {}",
  "// ordinary comment",
])("N8 valid %s", (s) => expect(scan(s)).toEqual([]));
test("N4 rename inline test retains assertion", () => {
  const r = repo();
  r.save("a.test.ts", "test('a',()=>{ expect(calc(1)).toBe(1) })");
  r.commit();
  r.save("a.test.ts", "test('renamed',()=>{ expect(calc(1)).toBe(1) })");
  expect(r.check("--fast").status).toBe("PASS");
});
test("N3 empty staged verification reads required manifest from index", () => {
  const r = gate(good, { enforce: true });
  r.save(".verdictgate-manifest.json", baseline);
  expect(r.check("--staged").findings).toContainEqual(
    expect.objectContaining({ rule: "MISSING_BASELINE_TESTS" }),
  );
  r.commit();
  expect(r.check("--staged").status).toBe("PASS");
}, 15000);
test("N3 damaged optional manifest still reports tampering", () => {
  const r = gate(good);
  r.save(".verdictgate-manifest.json", baseline);
  r.commit();
  r.save(".verdictgate-manifest.json", "{");
  expect(r.check().findings).toContainEqual(
    expect.objectContaining({ rule: "VERDICTGATE_TAMPERED" }),
  );
});
test("N8 plan without any point is incomplete", () => {
  expect(parseTap("TAP version 13\n1..2\n")?.metricStatus).toBe("partial");
  expect(parseTap("TAP version 13\n1..0\n")?.metricStatus).toBe("complete");
});
test("N1 standalone exit and ordinary exit code", () => {
  expect(noopChanges(pkg("vitest"), pkg("exit /b 0"))).toEqual(["test"]);
  expect(noopChanges(pkg("vitest"), pkg("vitest || exit /b 1"))).toEqual([]);
});
