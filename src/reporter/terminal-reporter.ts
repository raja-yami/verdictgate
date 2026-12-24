import type { Receipt } from "../types";
import { ordered, failed } from "./receipt";
import { registry } from "../scanner/registry";
export function terminal(
  input: Receipt,
  scope = "working-tree",
  tree?: string,
) {
  const r = ordered(input),
    s = r.summary;
  const gates = r.gates.map(
    (g) =>
      g.name +
      " exit=" +
      g.exit +
      " " +
      g.durationMs +
      "ms " +
      (g.testsRan !== undefined ? g.testsRan + " tests " : "") +
      (g.error || g.summary || ""),
  );
  const rows = [
    ...new Set(
      r.findings
        .filter((f) => f.severity !== "waived")
        .map(
          (f) =>
            f.rule +
            " " +
            (f.file.length > 120
              ? f.file.slice(0, 38) + "..." + f.file.slice(-79)
              : f.file) +
            ":" +
            f.line +
            " " +
            (f.message || registry[f.rule].description),
        ),
    ),
  ];
  return [
    r.status + " (" + r.mode + ")",
    ...(r.status === "PASS"
      ? [
          "Scope: " + scope + (tree ? " tree=" + tree : ""),
          "Not evaluated: semantic correctness",
        ]
      : []),
    r.note,
    ...gates.slice(0, r.gates.filter(failed).length),
    ...rows,
    ...gates.slice(s.gatesFailed),
    s.blockers +
      " blockers, " +
      s.warnings +
      " warnings" +
      (s.waived ? ", " + s.waived + " waived" : "") +
      ", gates " +
      s.gatesPassed +
      " passed / " +
      s.gatesFailed +
      " failed, " +
      r.gates.reduce((sum, g) => sum + g.durationMs, 0) +
      "ms",
  ]
    .filter(Boolean)
    .join("\n")
    .replace(/[\x00-\x09\x0b-\x1f\x7f]/g, "");
}
