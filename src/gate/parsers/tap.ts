import { stripVTControlCharacters } from "node:util";
import { redact } from "../../reporter/redact";
import type { FailedTestDetail } from "../../types";
import type { ParsedTestReport } from "./types";

type TapNode = {
  depth: number;
  name: string;
  ok: boolean;
  skip: boolean;
  todo: boolean;
  isParent: boolean;
  location?: string;
  error?: string;
  failureType?: string;
};

export function looksLikeTap(text: string): boolean {
  const clean = stripVTControlCharacters(text);
  return (
    /^TAP version (?:13|14)\b/m.test(clean) ||
    (/^\s*(?:not )?ok\s+\d+\s+-/m.test(clean) &&
      /^\s*1\.\.\d+\s*$/m.test(clean))
  );
}

export function parseTap(rawText: string): ParsedTestReport | undefined {
  const text = redact(stripVTControlCharacters(rawText));
  if (!looksLikeTap(text)) return undefined;

  const streams = text
    .split(/(?=^TAP version (?:13|14)\b)/m)
    .filter((b) => /^TAP version /.test(b));
  if (streams.length > 1) {
    const reports = streams.map(parseTap);
    const combined = reports.find((r) => !!r);
    if (!combined) return;
    for (const r of reports) {
      if (!r) {
        combined.metricStatus = "partial";
        continue;
      }
      if (r === combined) continue;
      for (const k of [
        "testsPassed",
        "testsRan",
        "testsSkipped",
        "testsFailed",
        "expectedFailures",
        "suitesDetected",
      ] as const)
        combined[k] += r[k];
      for (const k of [
        "failedTestIds",
        "executedTestIds",
        "errorTestIds",
      ] as const)
        combined[k] = combined[k].concat(r[k]);
      combined.failedTestDetails = combined.failedTestDetails.concat(
        r.failedTestDetails,
      );
      combined.emptySuite ||= r.emptySuite;
      if (r.metricStatus !== "complete") combined.metricStatus = "partial";
    }
    return combined;
  }
  const lines = text.split(/\r?\n/);
  const nodes: TapNode[] = [];
  let inYaml = false;
  let yamlIndent = 0;
  let lastNode: TapNode | undefined;
  let bailOut = false;
  let emptyPlan = false;
  let hasSubtestsAtDepth = new Set<number>();
  let planSeen = false;
  let planCount = 0,
    expected = 0;
  let sawZeroTestsComment = false;
  let sawSuitesZero = false;

  for (const raw of lines) {
    // Strip CR if any
    const line = raw.replace(/\r$/, "");
    const indent = line.match(/^ */)?.[0].length ?? 0;
    const trimmed = line.trim();
    if (!trimmed) continue;

    if (inYaml) {
      if (trimmed === "..." && indent >= yamlIndent - 2) {
        inYaml = false;
        continue;
      }
      if (lastNode) {
        const kv = /^([a-zA-Z_]+):\s*(.*)$/.exec(trimmed);
        if (kv) {
          const val = kv[2].replace(/^['"]|['"]$/g, "").trim();
          if (kv[1] === "location") lastNode.location = val;
          else if (kv[1] === "error") lastNode.error = val;
          else if (kv[1] === "failureType") {
            lastNode.failureType = val;
            if (val === "subtestsFailed") lastNode.isParent = true;
          }
        }
      }
      continue;
    }

    if (trimmed === "---" && lastNode && indent > lastNode.depth) {
      inYaml = true;
      yamlIndent = indent;
      continue;
    }

    if (/^Bail out!/i.test(trimmed)) {
      bailOut = true;
      continue;
    }

    if (/^#\s*tests\s+0\b/i.test(trimmed)) {
      sawZeroTestsComment = true;
      continue;
    }
    if (/^#\s*suites\s+0\b/i.test(trimmed)) {
      sawSuitesZero = true;
      continue;
    }

    const plan = /^1\.\.(\d+)(?:\s+#.*)?$/.exec(trimmed);
    if (plan) {
      planSeen = true;
      planCount++;
      if (indent === 0) expected = Math.max(expected, Number(plan[1]));
      if (indent === 0 && Number(plan[1]) === 0) {
        emptyPlan = true;
      }
      continue;
    }

    if (trimmed.startsWith("# Subtest:")) {
      // Subtest headers imply children at indent+4
      hasSubtestsAtDepth.add(indent + 4);
      continue;
    }

    const result = /^(not )?ok\s+(\d+)(?:\s*-\s*(.*)|\s+(.*))?$/.exec(trimmed);
    if (result) {
      const ok = !result[1];
      let rest = (result[3] ?? result[4] ?? `test ${result[2]}`).trim();
      let skip = false;
      let todo = false;
      const dir = /(?:^|\s+)#\s+(SKIP|TODO)\b(.*)$/i.exec(rest);
      if (dir) {
        const kw = dir[1].toUpperCase();
        if (kw === "SKIP") skip = true;
        else if (kw === "TODO") todo = true;
        rest = rest.slice(0, dir.index).trim();
      }
      const node: TapNode = {
        depth: indent,
        name: rest || `test ${result[2]}`,
        ok,
        skip,
        todo,
        isParent: false,
      };
      // If a previous node in `nodes` sits at a strictly deeper indent right before this node,
      // this node is a parent rollup line — mark it so we don't double-count.
      const prev = nodes.at(-1);
      if (prev && prev.depth > node.depth) {
        node.isParent = true;
      }
      nodes.push(node);
      lastNode = node;
    }
  }

  // Secondary check: mark any node that precedes a deeper node? No, in TAP v13/14 subtests
  // are emitted *before* their parent `ok`/`not ok` summary line!
  const partial =
    bailOut || nodes.filter((n) => n.depth === 0).length < expected;
  const leaves = nodes.filter((n) => !n.isParent);
  const effective = leaves.length > 0 ? leaves : nodes;

  if (!effective.length && !emptyPlan && !bailOut && !planSeen)
    return undefined;

  let testsPassed = 0;
  let testsFailed = 0;
  let testsSkipped = 0;
  const executedTestIds: string[] = [];
  const rawFailures: TapNode[] = [];

  for (const n of effective) {
    const location = n.location
      ?.replaceAll("\\", "/")
      .replace(/:\d+(?::\d+)?$/, "");
    executedTestIds.push(location ? `${location}::${n.name}` : n.name);
    if (n.skip || n.todo) testsSkipped++;
    else if (n.ok) testsPassed++;
    else {
      testsFailed++;
      rawFailures.push(n);
    }
  }
  if (bailOut && testsFailed === 0) testsFailed = 1;

  const nameCounts = new Map<string, number>();
  for (const f of rawFailures) {
    nameCounts.set(f.name, (nameCounts.get(f.name) ?? 0) + 1);
  }
  const failedTestIds: string[] = [];
  const failedTestDetails: FailedTestDetail[] = [];
  for (const f of rawFailures) {
    const dup = (nameCounts.get(f.name) ?? 0) > 1;
    let file: string | undefined;
    let lineNo: number | undefined;
    if (f.location) {
      const m = /^(.+?):(\d+)(?::\d+)?$/.exec(f.location);
      if (m) {
        file = m[1].replaceAll("\\", "/");
        lineNo = Number(m[2]);
      } else {
        file = f.location.replaceAll("\\", "/");
      }
    }
    const id = dup && file ? `${file}::${f.name}` : f.name;
    failedTestIds.push(id);
    failedTestDetails.push({
      id,
      name: f.name,
      ...(file ? { file } : {}),
      ...(lineNo !== undefined ? { line: lineNo } : {}),
      ...(f.error ? { reason: f.error.slice(0, 200) } : {}),
    });
  }

  const allFileOnly =
    effective.length > 0 &&
    effective.every(
      (n) => n.depth === 0 && /\.(?:[cm]?[jt]sx?)$/i.test(n.name),
    );
  const isNodeEmptyFile =
    allFileOnly && (sawSuitesZero || hasSubtestsAtDepth.size === 0);

  if (isNodeEmptyFile) {
    return {
      suitesDetected: Math.max(1, planCount),
      testsRan: 0,
      testsPassed: 0,
      testsFailed: 0,
      testsSkipped: 0,
      expectedFailures: 0,
      executedTestIds: [],
      failedTestIds: [],
      errorTestIds: [],
      failedTestDetails: [],
      failureIdConfidence: "low",
      emptySuite: true,
      metricStatus: partial ? "partial" : "complete",
    };
  }

  const testsRan = testsPassed + testsFailed + testsSkipped;
  return {
    suitesDetected: Math.max(1, planCount),
    testsRan,
    testsPassed,
    testsFailed,
    testsSkipped,
    expectedFailures: 0,
    executedTestIds,
    failedTestIds,
    errorTestIds: [],
    failedTestDetails,
    failureIdConfidence: "high",
    emptySuite:
      sawZeroTestsComment || (testsRan === 0 && (emptyPlan || !bailOut)),
    metricStatus: partial ? "partial" : "complete",
  };
}
