import { test, expect } from "vitest";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { repo } from "./repo";
import { parseJsTs } from "../src/scanner/parser/js-ts";
import { parsePython } from "../src/scanner/parser/python";

function put(
  r: ReturnType<typeof repo>,
  file: string,
  body: string | Buffer,
) {
  const full = join(r.cwd, file);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, body);
}

test("multiline expect and cross-hunk ASSERTION_WEAKENED detected structurally", () => {
  const parsed = parseJsTs(
    "import { strict as myAssert } from 'node:assert';\n" +
      "test('multi', () => {\n" +
      "  expect(\n" +
      "    result\n" +
      "  )\n" +
      "    .toEqual({ ok: true });\n" +
      "  myAssert.equal(1, 1);\n" +
      "});\n",
  );
  expect(parsed.confidence).toBe("structural");
  expect(parsed.assertions.length).toBe(2);
  expect(parsed.assertions[0]).toMatchObject({
    callee: "expect.toEqual",
    strength: "strong",
    target: "result",
  });
  expect(parsed.assertions[1]).toMatchObject({
    callee: "assert.equal",
    trivial: true,
  });

  const r = repo();
  put(
    r,
    "cross.test.ts",
    "test('a', () => {\n  expect(user).toEqual({ id: 1 });\n});\n" +
      "// 1\n// 2\n// 3\n// 4\n// 5\n" +
      "test('b', () => {\n  const x = 1;\n});\n",
  );
  r.commit();
  put(
    r,
    "cross.test.ts",
    "test('a', () => {\n  // removed strong assertion\n});\n" +
      "// 1\n// 2\n// 3\n// 4\n// 5\n" +
      "test('b', () => {\n  expect(user).toBeDefined();\n});\n",
  );
  const res = r.check("--fast");
  expect(res.findings.map((f: { rule: string }) => f.rule)).toContain(
    "ASSERTION_WEAKENED",
  );
}, 30000);

test("Google Apps Script (.gs) files are scanned", () => {
  const r = repo();
  put(
    r,
    "Code.gs",
    "function run() {\n  try { doWork(); } catch (e) {}\n  console.log('dbg');\n}\n",
  );
  const res = r.check("--fast");
  expect(res.status).toBe("BLOCKED");
  const rules = res.findings.map((f: { rule: string }) => f.rule).sort();
  expect(rules).toEqual(["CONSOLE_DEBUG_LEFT", "EMPTY_CATCH"]);
}, 30000);

test("LARGE_BINARY_OR_ARCHIVE flags archives and oversized binaries, ignores large plain text and honors maxBinaryBytes=0", () => {
  const r = repo();
  put(r, "bundle.zip", Buffer.from("PK\x03\x04dummy"));
  const bigBin = Buffer.alloc(600000, 1);
  bigBin[0] = 0; // NUL byte -> binary
  put(r, "blob.bin", bigBin);
  // Large plain-text file must NOT trigger LARGE_BINARY_OR_ARCHIVE
  put(r, "data.json", "a".repeat(600000));
  const res = r.check("--fast", "--all-findings");
  const flagged = res.findings
    .filter((f: { rule: string }) => f.rule === "LARGE_BINARY_OR_ARCHIVE")
    .map((f: { file: string }) => f.file)
    .sort();
  expect(flagged).toEqual(["blob.bin", "bundle.zip"]);

  // maxBinaryBytes: 0 disables binary size check (still flags archive)
  put(
    r,
    "../hyg.json",
    JSON.stringify({ hygiene: { maxBinaryBytes: 0 } }),
  );
  const disabled = r.check("--fast", "--config", "../hyg.json", "--all-findings");
  const dFiles = disabled.findings
    .filter((f: { rule: string }) => f.rule === "LARGE_BINARY_OR_ARCHIVE")
    .map((f: { file: string }) => f.file);
  expect(dFiles).toEqual(["bundle.zip"]);

  // Scoped waiver exempts archive in allowed dir
  put(
    r,
    "../hyg2.json",
    JSON.stringify({
      waivers: [
        {
          rule: "LARGE_BINARY_OR_ARCHIVE",
          path: "bundle.zip",
          reason: "Approved release fixture",
        },
      ],
    }),
  );
  const waived = r.check("--fast", "--config", "../hyg2.json", "--all-findings");
  expect(
    waived.findings.filter(
      (f: { file: string; severity: string }) =>
        f.file === "bundle.zip" && f.severity !== "waived",
    ),
  ).toEqual([]);
}, 30000);

test("broken syntax falls back to parseConfidence: 'heuristic'", () => {
  expect(parseJsTs("function broken( { const x = 1;").confidence).toBe(
    "heuristic",
  );
  expect(parsePython('def f():\n    s = """unterminated\n').confidence).toBe(
    "heuristic",
  );

  const r = repo();
  put(r, "broken.ts", "function broken( {\n  console.log('hi');\n");
  const res = r.cli("check", "--fast", "--json", "--report-full", "../h.json");
  expect(res.status).toBe(0);
  const audit = JSON.parse(readFileSync(join(r.root, "h.json"), "utf8"));
  expect(audit.parseConfidence).toBe("heuristic");
  expect(audit.findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ rule: "CONSOLE_DEBUG_LEFT" }),
    ]),
  );
}, 30000);
