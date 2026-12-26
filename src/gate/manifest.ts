import { redact } from "../reporter/redact";
import { contained } from "./path";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type {
  CheatFinding,
  GateConfig,
  GateResult,
  ManifestScope,
} from "../types";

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
  const map: Record<string, string[]> = Object.create(null);
  const seenLower = new Set<string>();
  for (const g of gates) {
    if (g.category !== "test") continue;
    const key = g.name.normalize("NFC").trim();
    const lower = key.toLowerCase();
    if (seenLower.has(lower)) {
      throw Error(`Duplicate test gate name "${key}" in manifest`);
    }
    seenLower.add(lower);
    const ids = [...new Set((g.executedTestIds ?? []).map(redact))].sort();
    map[key] = ids;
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

export type ManifestEvaluationOptions = {
  scope?: ManifestScope;
  configuredGates?: GateConfig[];
  excludedGates?: Map<string, string>;
};

export type ManifestEvaluationResult = {
  findings: CheatFinding[];
  excluded: Array<{ gate: string; reason: string }>;
};

export function evaluateManifest(
  manifest: TestManifest,
  gates: GateResult[],
  enforce: boolean,
  opts?: ManifestEvaluationOptions,
): ManifestEvaluationResult {
  const findings: CheatFinding[] = [];
  const excluded: Array<{ gate: string; reason: string }> = [];
  const scope = opts?.scope ?? "global";
  const byName = new Map(gates.map((g) => [g.name.normalize("NFC").trim(), g]));
  const configuredTestNames = opts?.configuredGates?.length
    ? new Set(
        opts.configuredGates
          .filter((g) => g.category === "test")
          .map((g) => g.name.normalize("NFC").trim()),
      )
    : null;

  for (const [rawGateName, expectedIds] of Object.entries(manifest.gates)) {
    const gateName = rawGateName.normalize("NFC").trim();
    if (!expectedIds.length) continue;
    if (scope === "selected") {
      if (configuredTestNames && !configuredTestNames.has(gateName)) {
        findings.push({
          file: ".",
          line: 1,
          rule: "MISSING_BASELINE_TESTS",
          severity: enforce ? "block" : "warn",
          message: `Gate "${gateName}" in baseline manifest is no longer configured in gates[] (${expectedIds.length} baseline test(s))`,
        });
        continue;
      }
      const excludeReason = opts?.excludedGates?.get(gateName);
      if (excludeReason !== undefined) {
        excluded.push({ gate: gateName, reason: excludeReason });
        continue;
      }
    }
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
  return { findings, excluded };
}

export function checkManifest(
  manifest: TestManifest,
  gates: GateResult[],
  enforce: boolean,
): CheatFinding[] {
  return evaluateManifest(manifest, gates, enforce).findings;
}
