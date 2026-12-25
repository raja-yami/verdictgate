import { redact } from "../reporter/redact";
import { contained } from "./path";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { CheatFinding, GateResult } from "../types";

export const DEFAULT_MANIFEST_PATH = ".verdictgate-manifest.json";

export type TestManifest = {
  schemaVersion: 1;
  generatedAt: string;
  gates: Record<string, string[]>;
};

export function loadManifest(
  path = DEFAULT_MANIFEST_PATH,
): TestManifest | undefined {
  path = contained(process.cwd(), process.cwd(), path);
  if (!existsSync(path)) return undefined;
  const data = JSON.parse(readFileSync(path, "utf8"));
  if (
    !data ||
    typeof data !== "object" ||
    data.schemaVersion !== 1 ||
    !data.gates ||
    typeof data.gates !== "object" ||
    Array.isArray(data.gates) ||
    !Object.values(data.gates).every(
      (ids) => Array.isArray(ids) && ids.every((id) => typeof id === "string"),
    )
  ) {
    throw Error("Invalid manifest " + path);
  }
  return data as TestManifest;
}

export function saveManifest(
  gates: GateResult[],
  path = DEFAULT_MANIFEST_PATH,
): TestManifest {
  const map: Record<string, string[]> = {};
  for (const g of gates) {
    if (g.category !== "test") continue;
    const ids = [...new Set((g.executedTestIds ?? []).map(redact))].sort();
    map[g.name] = ids;
  }
  const manifest: TestManifest = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    gates: map,
  };
  writeFileSync(
    contained(process.cwd(), process.cwd(), path),
    JSON.stringify(manifest, null, 2) + "\n",
    "utf8",
  );
  return manifest;
}

export function checkManifest(
  manifest: TestManifest,
  gates: GateResult[],
  enforce: boolean,
): CheatFinding[] {
  const findings: CheatFinding[] = [];
  const byName = new Map(gates.map((g) => [g.name, g]));
  for (const [gateName, expectedIds] of Object.entries(manifest.gates)) {
    if (!expectedIds.length) continue;
    const gate = byName.get(gateName);
    const ran = new Set((gate?.executedTestIds ?? []).map(redact));
    const missing = expectedIds.filter((id) => !ran.has(id));
    if (missing.length > 0) {
      findings.push({
        file: gate?.cwd ?? ".",
        line: 1,
        rule: "MISSING_BASELINE_TESTS",
        severity: enforce ? "block" : "warn",
        message: `Gate "${gateName}" missing ${missing.length} baseline test(s): ${missing.slice(0, 3).join(", ")}`,
      });
    }
  }
  return findings;
}
