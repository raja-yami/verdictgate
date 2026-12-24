import { sanitize } from "./redact";
import type { Receipt } from "../types";
import { ordered, failed } from "./receipt";
const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v));
function clip(s: string, max: number) {
  if (bytes(s) <= max) return s;
  const chars = Array.from(s);
  let n = Math.min(chars.length, max);
  while (n > 0) {
    const cut =
      chars.slice(0, Math.floor(n / 3)).join("") +
      "..." +
      chars.slice(-Math.ceil((2 * n) / 3)).join("");
    if (bytes(cut) <= max) return cut;
    n--;
  }
  return "...";
}
export function json(input: Receipt) {
  const r = ordered(sanitize(input));
  const activeFindings = r.findings.filter((f) => f.severity !== "waived");
  const out: Receipt = {
    ...r,
    ...(r.strict ? { strict: true } : { strict: undefined }),
    ...(r.incomplete ? { incomplete: true } : { incomplete: undefined }),
    ...(r.skipped && r.skipped > 0 ? { skipped: r.skipped } : { skipped: undefined }),
    ...(r.report ? { report: clip(r.report, 64) } : { report: undefined }),
    findings: [],
    gates: [],
    omitted: r.omitted + activeFindings.length + r.gates.length,
    note: r.note ? clip(r.note, 128) : undefined,
  };
  const seen = new Set<string>();
  const compact = activeFindings.length > 20;
  function add<T>(list: T[], item: T) {
    const key = JSON.stringify(item);
    if (seen.has(key)) return;
    seen.add(key);
    list.push(item);
    out.omitted--;
    if (bytes(out) > 767) {
      list.pop();
      out.omitted++;
    }
  }
  function gates(bad: boolean) {
    for (const g of r.gates.filter((g) => failed(g) === bad)) {
      add(out.gates, {
        exit: g.exit,
        durationMs: g.durationMs,
        testsRan: g.testsRan,
        testsPassed: g.testsPassed,
        testsFailed: g.testsFailed,
        testsSkipped: g.testsSkipped,
        expectedFailures: g.expectedFailures,
        failedTestIds: g.failedTestIds?.slice(0, 2).map((id) => clip(id, 48)),
        errorTestIds: g.errorTestIds?.slice(0, 2).map((id) => clip(id, 48)),
        name: clip(g.name, 36),
        error: g.error ? clip(g.error, compact ? 24 : 100) : undefined,
        summary: g.summary ? clip(g.summary, 48) : undefined,
      });
    }
  }
  function findings(severity: "block" | "warn") {
    for (const f of activeFindings) {
      if (f.severity !== severity) continue;
      add(out.findings, {
        rule: f.rule,
        severity: f.severity,
        line: f.line,
        file: clip(f.file, compact ? 24 : 112),
      });
      if (out.findings.length >= 7) break;
    }
  }
  gates(true);
  findings("block");
  gates(false);
  findings("warn");
  return JSON.stringify(out);
}
