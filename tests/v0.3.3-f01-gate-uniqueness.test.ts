import { test, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repo } from "./repo";
import { saveManifest } from "../src/gate/manifest";

const EXISTING_MANIFEST =
  JSON.stringify(
    {
      schemaVersion: 1,
      generatedAt: "2026-01-01T00:00:00.000Z",
      gates: { unit: ["existing.test.ts::keep-me"] },
    },
    null,
    2,
  ) + "\n";

test("F01: duplicate gate name is rejected with exit 2 and preserves manifest", () => {
  const r = repo();
  r.save("run-a.cjs", "process.stdout.write('TAP version 13\\nok 1 - a\\n1..1\\n');\n");
  r.save("run-b.cjs", "process.stdout.write('TAP version 13\\nok 1 - b\\n1..1\\n');\n");
  r.save(".verdictgate-manifest.json", EXISTING_MANIFEST);
  r.save(
    ".verdictgate.json",
    JSON.stringify({
      gates: [
        { name: "unit", cmd: "node run-a.cjs", category: "test", reportFormat: "tap" },
        { name: "unit", cmd: "node run-b.cjs", category: "test", reportFormat: "tap" },
      ],
    }),
  );
  r.commit();

  const upd = r.cli("manifest", "update");
  expect(upd.status).toBe(2);
  expect(upd.stdout + upd.stderr).toContain("unit");
  expect(upd.stdout + upd.stderr).toContain("gates[0]");
  expect(upd.stdout + upd.stderr).toContain("gates[1]");
  expect(readFileSync(join(r.cwd, ".verdictgate-manifest.json"), "utf8")).toBe(
    EXISTING_MANIFEST,
  );

  const chk = r.check();
  expect(chk.exit).toBe(2);
  expect(chk.status).toBe("ERROR");
  expect(chk.note).toContain("unit");
  expect(chk.note).toContain("gates[0]");
  expect(chk.note).toContain("gates[1]");
  expect(readFileSync(join(r.cwd, ".verdictgate-manifest.json"), "utf8")).toBe(
    EXISTING_MANIFEST,
  );
}, 30000);

test("F01: trimmed whitespace duplicate gate name is rejected with exit 2", () => {
  const r = repo();
  r.save("run-a.cjs", "process.stdout.write('TAP version 13\\nok 1 - a\\n1..1\\n');\n");
  r.save("run-b.cjs", "process.stdout.write('TAP version 13\\nok 1 - b\\n1..1\\n');\n");
  r.save(".verdictgate-manifest.json", EXISTING_MANIFEST);
  r.save(
    ".verdictgate.json",
    JSON.stringify({
      gates: [
        { name: "unit", cmd: "node run-a.cjs", category: "test", reportFormat: "tap" },
        { name: " unit ", cmd: "node run-b.cjs", category: "test", reportFormat: "tap" },
      ],
    }),
  );
  r.commit();

  const upd = r.cli("manifest", "update");
  expect(upd.status).toBe(2);
  expect(upd.stdout + upd.stderr).toContain("unit");
  expect(upd.stdout + upd.stderr).toContain("gates[0]");
  expect(upd.stdout + upd.stderr).toContain("gates[1]");
  expect(readFileSync(join(r.cwd, ".verdictgate-manifest.json"), "utf8")).toBe(
    EXISTING_MANIFEST,
  );

  const chk = r.check();
  expect(chk.exit).toBe(2);
  expect(chk.status).toBe("ERROR");
  expect(chk.note).toContain("unit");
  expect(chk.note).toContain("gates[0]");
  expect(chk.note).toContain("gates[1]");

  // Direct API guard also rejects duplicates without writing.
  expect(() =>
    saveManifest(
      [
        { name: "unit", category: "test", exit: 0, durationMs: 1, executedTestIds: ["a"] },
        { name: " unit ", category: "test", exit: 0, durationMs: 1, executedTestIds: ["b"] },
      ],
      ".verdictgate-manifest.json",
    ),
  ).toThrow(/Duplicate test gate name "unit"/);
}, 30000);

test("F01: unique gate names preserve both complete sets of test IDs", () => {
  const r = repo();
  r.save(
    "run-a.cjs",
    "process.stdout.write('TAP version 13\\nok 1 - alpha-1\\nok 2 - alpha-2\\n1..2\\n');\n",
  );
  r.save(
    "run-b.cjs",
    "process.stdout.write('TAP version 13\\nok 1 - beta-1\\nok 2 - beta-2\\n1..2\\n');\n",
  );
  r.save(
    ".verdictgate.json",
    JSON.stringify({
      gates: [
        { name: "unit:a", cmd: "node run-a.cjs", category: "test", reportFormat: "tap" },
        { name: "unit:b", cmd: "node run-b.cjs", category: "test", reportFormat: "tap" },
      ],
    }),
  );
  r.commit();

  const upd = r.cli("manifest", "update");
  expect(upd.status).toBe(0);
  const manifest = JSON.parse(
    readFileSync(join(r.cwd, ".verdictgate-manifest.json"), "utf8"),
  );
  expect(manifest.gates["unit:a"]).toEqual(["alpha-1", "alpha-2"]);
  expect(manifest.gates["unit:b"]).toEqual(["beta-1", "beta-2"]);
}, 30000);
