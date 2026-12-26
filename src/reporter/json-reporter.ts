import { sanitize } from "./redact";
import type { Receipt } from "../types";
import { ordered, failed } from "./receipt";

const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v), "utf8");

function stripBadChars(s: string): string {
  // Remove lone UTF-16 surrogates and U+FFFD so JSON v1 output stays clean valid Unicode.
  return s
    .replace(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]|\uFFFD/g,
      "",
    );
}

function clip(raw: string, max: number): string {
  const s = stripBadChars(raw);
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
  return max >= 5 ? "..." : "";
}

export function json(input: Receipt) {
  const r = ordered(sanitize(input));
  const activeFindings = r.findings.filter((f) => f.severity !== "waived");
  // Construct strictly with allowed Schema v1 keys (zero new keys).
  const out: Receipt = {
    schemaVersion: 1,
    ...(r.scope ? { scope: r.scope } : {}),
    ...(r.head ? { head: clip(String(r.head), 40) } : {}),
    ...(r.strict ? { strict: true } : {}),
    ...(r.incomplete ? { incomplete: true } : {}),
    ...(r.skipped && r.skipped > 0 ? { skipped: r.skipped } : {}),
    ...(r.report ? { report: clip(String(r.report), 64) } : {}),
    status: r.status,
    mode: r.mode,
    summary: {
      blockers: r.summary.blockers,
      warnings: r.summary.warnings,
      ...(r.summary.waived && r.summary.waived > 0
        ? { waived: r.summary.waived }
        : {}),
      gatesPassed: r.summary.gatesPassed,
      gatesFailed: r.summary.gatesFailed,
    },
    findings: [],
    gates: [],
    omitted: r.omitted + activeFindings.length + r.gates.length,
    ...(r.note ? { note: clip(String(r.note), 128) } : {}),
  };

  // Safety shrink loop in case extreme fuzzed base metadata exceeds 767 bytes.
  if (bytes(out) > 767 && out.note) {
    let limit = 64;
    while (bytes(out) > 767 && limit >= 8) {
      out.note = clip(out.note, limit);
      limit = Math.floor(limit / 2);
    }
    if (bytes(out) > 767) delete out.note;
  }
  if (bytes(out) > 767 && out.report) {
    out.report = clip(out.report, 16);
    if (bytes(out) > 767) delete out.report;
  }
  if (bytes(out) > 767 && out.head) {
    out.head = clip(out.head, 12);
    if (bytes(out) > 767) delete out.head;
  }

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
        failedTestIds: g.failedTestIds
          ?.slice(0, 2)
          .map((id) => clip(String(id), 48)),
        errorTestIds: g.errorTestIds
          ?.slice(0, 2)
          .map((id) => clip(String(id), 48)),
        name: clip(String(g.name), 36),
        error: g.error ? clip(String(g.error), compact ? 24 : 100) : undefined,
        summary: g.summary ? clip(String(g.summary), 48) : undefined,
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
        file: clip(String(f.file), compact ? 24 : 112),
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
