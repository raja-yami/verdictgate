import type { Receipt, GateResult, CheatFinding } from "../types";
import { registry } from "../scanner/registry";
export const failed = (g: GateResult) => !!g.error || g.exit !== 0;
export function ordered(r: Receipt) {
  const rank = (f: CheatFinding) =>
    Number(registry[f.rule].severity === "warn");
  return {
    ...r,
    findings: [...r.findings].sort((a, b) => rank(a) - rank(b)),
    gates: [...r.gates].sort((a, b) => Number(failed(b)) - Number(failed(a))),
  };
}
export function receipt(
  mode: Receipt["mode"],
  findings: CheatFinding[],
  gates: GateResult[],
  strict: boolean,
  note?: string,
  extraWarnings = 0,
  error = false,
): Receipt {
  const gatesFailed = gates.filter(failed).length;
  const blocks = findings.filter(
    (f) => registry[f.rule].severity === "block",
  ).length;
  const warnings = findings.length - blocks + extraWarnings;
  const blockers = blocks + gatesFailed + (strict ? warnings : 0);
  const infra = error || gates.some((g) => g.error?.startsWith("INFRA:"));
  return {
    schemaVersion: 1,
    mode,
    status: infra ? "ERROR" : blockers ? "BLOCKED" : warnings ? "WARN" : "PASS",
    summary: {
      blockers,
      warnings,
      gatesFailed,
      gatesPassed: gates.length - gatesFailed,
    },
    findings,
    gates,
    omitted: 0,
    note,
  };
}
