import { test, expect, onTestFinished } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { config } from "../src/config";
import { saveManifest } from "../src/gate/manifest";
import { detectSnapshotMissingDep } from "../src/gate/runner";
import { repo } from "./repo";

function put(base: string, file: string, body: string) {
  const full = join(base, file);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, body);
}

test("N06: assertion text containing Cannot find module stays BLOCKED, authentic loader errors stay INFRA", () => {
  // Unit checks for detectSnapshotMissingDep
  expect(
    detectSnapshotMissingDep(
      "AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:\n+ actual: \"Cannot find module 'lodash'\"\n- expected: 'ok'\n",
    ),
  ).toBeNull();
  expect(
    detectSnapshotMissingDep("error: \"Cannot find module 'lodash'\""),
  ).toBeNull();
  expect(
    detectSnapshotMissingDep(
      "Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'totally-uninstalled-pkg-xyz' imported from /tmp/a.test.mjs",
    ),
  ).toBe("totally-uninstalled-pkg-xyz");
  expect(
    detectSnapshotMissingDep(
      "Error: Cannot find module 'lodash'\nRequire stack:\n- /tmp/app.js\n",
    ),
  ).toBe("lodash");
  expect(
    detectSnapshotMissingDep(
      "Failed to resolve import \"missing-ui\" from \"src/App.tsx\".",
    ),
  ).toBe("missing-ui");

  // End-to-end --staged: failing test asserting "Cannot find module 'lodash'" MUST stay BLOCKED (exit 1)
  const r = repo();
  put(
    r.cwd,
    "package.json",
    JSON.stringify({
      name: "n06-test",
      type: "module",
      scripts: { test: "node --test a.test.mjs" },
    }) + "\n",
  );
  put(
    r.cwd,
    "a.test.mjs",
    `import test from 'node:test';
import assert from 'node:assert/strict';

test('checks error formatting', () => {
  assert.equal("Cannot find module 'lodash'", 'ok');
});
`,
  );
  r.commit();
  put(
    r.cwd,
    "a.test.mjs",
    `import test from 'node:test';
import assert from 'node:assert/strict';

test('checks error formatting', () => {
  assert.equal("Cannot find module 'lodash'", 'expected-ok');
});
`,
  );
  r.git("add", "a.test.mjs");

  const res = r.cli("check", "--staged", "--strict", "--json");
  expect(res.status).toBe(1);
  const data = JSON.parse(res.stdout);
  expect(data.status).toBe("BLOCKED");
  expect(String(data.gates[0].error ?? "")).not.toContain("INFRA:");
}, 30000);

test("N08: saveManifest allows prototype-property gate names; config normalizes NFC, rejects control chars and case-insensitive duplicates", () => {
  const scratch = mkdtempSync(join(tmpdir(), "vg-n08-"));
  onTestFinished(() =>
    rmSync(scratch, { recursive: true, force: true, maxRetries: 5 }),
  );
  const prevCwd = process.cwd();
  process.chdir(scratch);
  try {
    const manifest = saveManifest(
      [
        { name: "constructor", category: "test", exit: 0, durationMs: 1, executedTestIds: ["t1"] },
        { name: "toString", category: "test", exit: 0, durationMs: 1, executedTestIds: ["t2"] },
        { name: "__proto__", category: "test", exit: 0, durationMs: 1, executedTestIds: ["t3"] },
        { name: "hasOwnProperty", category: "test", exit: 0, durationMs: 1, executedTestIds: ["t4"] },
      ],
      ".verdictgate-manifest.json",
    );
    expect(Object.keys(manifest.gates)).toEqual([
      "constructor",
      "toString",
      "__proto__",
      "hasOwnProperty",
    ]);
    const raw = JSON.parse(
      readFileSync(join(scratch, ".verdictgate-manifest.json"), "utf8"),
    );
    expect(raw.gates.constructor).toEqual(["t1"]);
    expect(raw.gates.toString).toEqual(["t2"]);
    expect(raw.gates.hasOwnProperty).toEqual(["t4"]);
    expect(Object.prototype.hasOwnProperty.call(raw.gates, "__proto__")).toBe(
      true,
    );
    expect(raw.gates["__proto__"]).toEqual(["t3"]);
  } finally {
    process.chdir(prevCwd);
  }

  const writeCfg = (name: string, gates: unknown[]) => {
    const p = join(scratch, name);
    writeFileSync(p, JSON.stringify({ gates }));
    return p;
  };

  // Case-insensitive duplicate
  expect(() =>
    config(
      writeCfg("case.json", [
        { name: "Unit", cmd: "echo ok", category: "test" },
        { name: "unit", cmd: "echo ok", category: "test" },
      ]),
    ),
  ).toThrow(/Duplicate gate name/i);

  // NFC vs NFD equivalent
  expect(() =>
    config(
      writeCfg("nfc.json", [
        { name: "caf\u00e9", cmd: "echo ok", category: "test" },
        { name: "cafe\u0301", cmd: "echo ok", category: "test" },
      ]),
    ),
  ).toThrow(/Duplicate gate name/i);

  // ZWSP (\u200b) and RLO (\u202e) rejected
  expect(() =>
    config(
      writeCfg("zwsp.json", [
        { name: "unit\u200b", cmd: "echo ok", category: "test" },
      ]),
    ),
  ).toThrow(/control or format/i);

  expect(() =>
    config(
      writeCfg("rlo.json", [
        { name: "unit\u202e", cmd: "echo ok", category: "test" },
      ]),
    ),
  ).toThrow(/control or format/i);
});

test("N10: manifest update error names gate with no test IDs and suggests reportFormat / --test-reporter=tap", () => {
  const r = repo();
  put(r.cwd, "run.cjs", "console.log('Tests: 1 passed, 1 total');\n");
  put(
    r.cwd,
    ".verdictgate.json",
    JSON.stringify({
      gates: [
        {
          name: "plain-text-suite",
          cmd: "node run.cjs",
          category: "test",
          reportFormat: "text",
        },
      ],
    }),
  );
  r.commit();

  const res = r.cli("manifest", "update");
  expect(res.status).toBe(2);
  const out = res.stdout + res.stderr;
  expect(out).toContain("plain-text-suite");
  expect(out).toContain("reportFormat");
  expect(out).toContain("--test-reporter=tap");
}, 30000);

test("N11: --report-full EEXIST and missing parent directory fail fast before running gates", () => {
  const r = repo();
  const marker = join(r.root, "gate-should-not-run.txt");
  const existing = join(r.root, "existing-report.json");
  writeFileSync(existing, "{}\n");
  put(
    r.cwd,
    "run.cjs",
    `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran');\nconsole.log('TAP version 13\\nok 1 - a\\n1..1');\n`,
  );
  put(
    r.cwd,
    ".verdictgate.json",
    JSON.stringify({
      gates: [
        {
          name: "unit",
          cmd: "node run.cjs",
          category: "test",
          reportFormat: "tap",
        },
      ],
    }),
  );
  r.commit();

  const existRes = r.cli("check", "--json", "--report-full", existing);
  expect(existRes.status).toBe(2);
  expect(JSON.parse(existRes.stdout).note).toContain("EEXIST");
  expect(existsSync(marker)).toBe(false);

  const missingDirReport = join(r.root, "no-such-dir", "out.json");
  const dirRes = r.cli("check", "--json", "--report-full", missingDirReport);
  expect(dirRes.status).toBe(2);
  expect(JSON.parse(dirRes.stdout).note).toMatch(/directory/i);
  expect(existsSync(marker)).toBe(false);
}, 30000);
