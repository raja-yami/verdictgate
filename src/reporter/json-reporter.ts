import type { Receipt } from "../types";
export function json(r: Receipt) {
  const findings = r.findings
    .slice(0, 3)
    .map((f) => ({ ...f, file: f.file.slice(-60) }));
  const gates = [...r.gates].sort(
    (a, b) => Number(!!b.error) - Number(!!a.error),
  );
  const format = () =>
    JSON.stringify({
      ...r,
      findings,
      gates,
      omitted:
        r.findings.length + r.gates.length - findings.length - gates.length,
    });
  while (Buffer.byteLength(format()) > 390) {
    if (findings.length > 1) findings.pop();
    else if (gates.length > 1) gates.pop();
    else if (gates[0]?.error && gates[0].error.length > 16)
      gates[0] = { ...gates[0], error: gates[0].error.slice(0, 16) };
    else if (findings.length) findings.pop();
    else return JSON.stringify({ status: r.status, note: "Output truncated" });
  }
  return format();
}
