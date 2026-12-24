import { test, expect } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { repo } from "./repo";
import { applyWaivers } from "../src/scanner";
import { classifySuppression } from "../src/scanner/rules/type-bypass";
import { config } from "../src/config";

function put(r: ReturnType<typeof repo>, file: string, body: string) {
  const full = join(r.cwd, file);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, body);
}

test("classifySuppression distinguishes scoped, unscoped, and type-safety rules", () => {
  expect(classifySuppression("// @ts-ignore")).toBe("TYPE_SUPPRESSION");
  expect(classifySuppression("// @ts-nocheck")).toBe("TYPE_SUPPRESSION");
  expect(classifySuppression("# type: ignore")).toBe("TYPE_SUPPRESSION");
  expect(classifySuppression("# pyright: ignore")).toBe("TYPE_SUPPRESSION");
  expect(classifySuppression("# noqa")).toBe("TYPE_SUPPRESSION");
  expect(classifySuppression("/* eslint-disable */")).toBe("TYPE_SUPPRESSION");
  expect(classifySuppression("// eslint-disable-next-line")).toBe(
    "TYPE_SUPPRESSION",
  );
  expect(
    classifySuppression(
      "// eslint-disable-next-line @typescript-eslint/no-explicit-any",
    ),
  ).toBe("TYPE_SUPPRESSION");
  expect(
    classifySuppression(
      "// eslint-disable-next-line @typescript-eslint/ban-ts-comment",
    ),
  ).toBe("TYPE_SUPPRESSION");
  expect(
    classifySuppression(
      "/* eslint-disable-next-line @next/next/no-img-element */",
    ),
  ).toBe("LINT_SUPPRESSION_SCOPED");
  expect(
    classifySuppression(
      "/* eslint-disable-next-line @next/next/no-img-element */",
      ["@next/next/no-img-element"],
    ),
  ).toBeNull();
  expect(
    classifySuppression(
      "// eslint-disable-next-line @next/next/no-img-element, @typescript-eslint/no-explicit-any",
      ["@next/next/no-img-element"],
    ),
  ).toBe("TYPE_SUPPRESSION");
});

test("waiver validation rejects wildcard, non-waivable, empty reason, traversal, invalid date", () => {
  const r = repo();
  for (const bad of [
    { waivers: [{ rule: "*", path: "a.ts", reason: "nope" }] },
    {
      waivers: [
        { rule: "VERDICTGATE_TAMPERED", path: ".verdictgate.json", reason: "nope" },
      ],
    },
    { waivers: [{ rule: "CONSOLE_DEBUG_LEFT", path: "a.ts", reason: "   " }] },
    { waivers: [{ rule: "CONSOLE_DEBUG_LEFT", path: "../a.ts", reason: "x" }] },
    {
      waivers: [
        {
          rule: "CONSOLE_DEBUG_LEFT",
          path: "a.ts",
          reason: "x",
          expiresOn: "2026-02-30",
        },
      ],
    },
  ]) {
    put(r, "../bad-waiver.json", JSON.stringify(bad));
    expect(() => config(join(r.root, "bad-waiver.json"))).toThrow();
  }
});

test("expired waiver does not suppress finding and emits WAIVER_EXPIRED", () => {
  const res = applyWaivers(
    [
      {
        file: "src/logger.ts",
        line: 3,
        rule: "CONSOLE_DEBUG_LEFT",
        severity: "warn",
      },
    ],
    [
      {
        rule: "CONSOLE_DEBUG_LEFT",
        path: "src/logger.ts",
        reason: "legacy",
        expiresOn: "2025-01-01",
      },
    ],
    "2026-06-01",
  );
  expect(res).toEqual([
    expect.objectContaining({ rule: "CONSOLE_DEBUG_LEFT", severity: "warn" }),
    expect.objectContaining({ rule: "WAIVER_EXPIRED", severity: "warn" }),
  ]);
});

test("modifying waivers in diff triggers VERDICTGATE_TAMPERED and CONFIG_WEAKENED", () => {
  const r = repo();
  put(r, ".verdictgate.json", JSON.stringify({ allowlist: [] }));
  r.commit();
  put(
    r,
    ".verdictgate.json",
    JSON.stringify({
      allowlist: [],
      waivers: [
        {
          rule: "EMPTY_CATCH",
          path: "src/a.ts",
          reason: "self-waiver attempt",
        },
      ],
    }),
  );
  const out = r.check("--fast");
  expect(out.status).toBe("BLOCKED");
  const rules = out.findings.map((f: { rule: string }) => f.rule);
  expect(rules).toContain("VERDICTGATE_TAMPERED");
  expect(rules).toContain("CONFIG_WEAKENED");
}, 30000);
