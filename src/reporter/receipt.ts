import type { Receipt, GateResult, CheatFinding, Verdict, ExitCode } from "../types";
import { isInfraGate } from "../gate/failure";
export const failed = (g: GateResult) => !!g.error || g.exit !== 0;
export function exitCodeOf(status: Verdict): ExitCode {
  return status === "ERROR" ? 2 : status === "BLOCKED" ? 1 : 0;
}
export function ordered(r: Receipt) {
  const rank = (f: CheatFinding) =>
    f.severity === "block" ? 0 : f.severity === "warn" ? 1 : 2;
  return {
    ...r,
    findings: [...r.findings].sort((a, b) => rank(a) - rank(b)),
    gates: [...r.gates].sort((a, b) => Number(failed(b)) - Number(failed(a))),
  };
}
export function receipt(
  mode: Receipt["mode"],
  rawFindings: CheatFinding[],
  gates: GateResult[],
  strict: boolean,
  note?: string,
  extraWarnings = 0,
  error = false,
): Receipt {
  rawFindings = [
    ...new Map(
      rawFindings.map((f) => [
        [f.rule, f.file, f.line, f.severity, f.message ?? ""].join("\0"),
        f,
      ]),
    ).values(),
  ];
  const gatesFailed = gates.filter(failed).length;
  const waivedCount = rawFindings.filter((f) => f.severity === "waived").length;
  const findings = rawFindings.map((f) => {
    if (f.severity === "waived") return f;
    if (strict && f.severity === "warn") {
      return {
        ...f,
        severity: "block" as const,
        originalSeverity: f.originalSeverity ?? ("warn" as const),
      };
    }
    return f;
  });
  const active = findings.filter((f) => f.severity !== "waived");
  const activeBlocks = active.filter((f) => f.severity === "block").length;
  const activeWarnings = active.filter((f) => f.severity === "warn").length;
  const blockers = activeBlocks + gatesFailed + (strict ? extraWarnings : 0);
  const warnings = strict ? 0 : activeWarnings + extraWarnings;
  const infra = error || gates.some(isInfraGate);
  return {
    schemaVersion: 1,
    mode,
    status: infra ? "ERROR" : blockers ? "BLOCKED" : warnings ? "WARN" : "PASS",
    summary: {
      blockers,
      warnings,
      ...(waivedCount > 0 ? { waived: waivedCount } : {}),
      gatesFailed,
      gatesPassed: gates.length - gatesFailed,
    },
    findings,
    gates,
    omitted: 0,
    note,
  };
}
