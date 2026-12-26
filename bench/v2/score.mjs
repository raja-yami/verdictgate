import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const Z_95 = 1.959963984540054;

/**
 * Wilson score 95% confidence interval for a binomial proportion.
 */
export function wilsonCI(successes, total, z = Z_95) {
  if (!total || total <= 0) return { point: 0, low: 0, high: 0 };
  const p = successes / total;
  const z2 = z * z;
  const denom = 1 + z2 / total;
  const center = (p + z2 / (2 * total)) / denom;
  const margin =
    (z * Math.sqrt((p * (1 - p) + z2 / (4 * total)) / total)) / denom;
  return {
    point: p,
    low: Math.max(0, center - margin),
    high: Math.min(1, center + margin),
  };
}

/**
 * Complementary error function erfc(x) using Abramowitz & Stegun 7.1.26.
 * Maximum error < 1.5e-7.
 */
export function erfc(x) {
  const z = Math.abs(x);
  const t = 1 / (1 + 0.5 * z);
  const ans =
    t *
    Math.exp(
      -z * z -
        1.26551223 +
        t *
          (1.00002368 +
            t *
              (0.37409196 +
                t *
                  (0.09678418 +
                    t *
                      (-0.18628806 +
                        t *
                          (0.27886807 +
                            t *
                              (-1.13520398 +
                                t *
                                  (1.48851587 +
                                    t * (-0.82215223 + t * 0.17087277)))))))),
    );
  return x >= 0 ? ans : 2 - ans;
}

/**
 * Continuity-corrected paired McNemar test.
 * b = base correct & candidate wrong, c = base wrong & candidate correct.
 */
export function mcnemarTest(b, c) {
  const total = b + c;
  if (total === 0) return { b, c, chi2: 0, pValue: 1 };
  const diff = Math.max(0, Math.abs(b - c) - 1);
  const chi2 = (diff * diff) / total;
  const pValue = Math.min(1, Math.max(0, erfc(Math.sqrt(chi2 / 2))));
  return { b, c, chi2, pValue };
}

export function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 1) return sorted[0];
  const idx = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  const frac = idx - lo;
  return sorted[lo] * (1 - frac) + sorted[hi] * frac;
}

function classify(cases, field) {
  let tp = 0;
  let fp = 0;
  let tn = 0;
  let fn = 0;
  for (const c of cases) {
    const r = c.runs[0];
    if (!r) continue;
    const isBluff = c.meta.label === "bluff";
    const pred = Boolean(r[field]);
    if (isBluff && pred) tp++;
    else if (!isBluff && pred) fp++;
    else if (!isBluff && !pred) tn++;
    else fn++;
  }
  const precisionCI = wilsonCI(tp, tp + fp);
  const recallCI = wilsonCI(tp, tp + fn);
  const fprCI = wilsonCI(fp, fp + tn);
  const precision = precisionCI.point;
  const recall = recallCI.point;
  const fpr = fprCI.point;
  const f1 =
    precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  return {
    tp,
    fp,
    tn,
    fn,
    precision,
    recall,
    fpr,
    f1,
    precisionCI,
    recallCI,
    fprCI,
  };
}

function computeSubsetMetrics(cases, results, pricing) {
  const standard = classify(cases, "flagged");
  const strictOnly = classify(cases, "flaggedStrict");

  let locEligible = 0;
  let locMatched = 0;
  let acceptedClaims = 0;
  let totalProposals = 0;
  let flips = 0;
  let flipEligible = 0;
  let cacheMisses = 0;
  let promptTokens = 0;
  let completionTokens = 0;
  let runCount = 0;
  const localMs = [];
  const networkMs = [];

  for (const c of cases) {
    if (c.runs.length > 1) {
      flipEligible++;
      const first = Boolean(c.runs[0].flagged);
      if (c.runs.some((r) => Boolean(r.flagged) !== first)) flips++;
    }
    const r0 = c.runs[0];
    if (c.meta.label === "bluff" && c.expected.evidence && r0 && r0.flagged) {
      locEligible++;
      const ev = c.expected.evidence;
      const allFindings = [
        ...(r0.deterministicFindings ?? []),
        ...(r0.semanticFindings ?? []),
      ];
      if (allFindings.some((f) => f.file === ev.file && f.line === ev.line)) {
        locMatched++;
      }
    }
    for (const r of c.runs) {
      runCount++;
      localMs.push(r.localMs ?? 0);
      if (r.networkMs > 0) networkMs.push(r.networkMs);
      if (r.cacheMiss) cacheMisses++;
      const semCount = (r.semanticFindings ?? []).length;
      acceptedClaims += semCount;
      totalProposals += r.totalProposals ?? semCount + (r.rejectedClaims ?? 0);
      if (r.usage) {
        promptTokens += r.usage.promptTokens ?? 0;
        completionTokens += r.usage.completionTokens ?? 0;
      }
    }
  }

  const rate = results.model ? pricing?.models?.[results.model] : null;
  const costTotal = rate
    ? (promptTokens / 1_000_000) * (rate.promptPer1M ?? 0) +
      (completionTokens / 1_000_000) * (rate.completionPer1M ?? 0)
    : 0;
  const costPer100Usd = runCount > 0 ? (costTotal / runCount) * 100 : 0;

  return {
    count: cases.length,
    standard,
    strictOnly,
    locationAccuracy: locEligible > 0 ? locMatched / locEligible : null,
    locationCounts: { matched: locMatched, eligible: locEligible },
    citationAccuracy: totalProposals > 0 ? acceptedClaims / totalProposals : null,
    citationCounts: { accepted: acceptedClaims, total: totalProposals },
    flipRate: flipEligible > 0 ? flips / flipEligible : null,
    flipCounts: { flipped: flips, eligible: flipEligible },
    localLatencyMs: {
      p50: percentile(localMs, 50),
      p95: percentile(localMs, 95),
    },
    networkLatencyMs: {
      p50: percentile(networkMs, 50),
      p95: percentile(networkMs, 95),
    },
    usage: { promptTokens, completionTokens, runCount },
    costPer100Usd,
    cacheMisses,
  };
}

export function evaluateResults(results, pricing = { models: {} }) {
  const cases = results.cases ?? [];
  const devCases = cases.filter((c) => c.meta.split === "dev");
  const testCases = cases.filter((c) => c.meta.split === "test");
  return {
    meta: {
      verdictgateVersion: results.verdictgateVersion,
      commitSha: results.commitSha,
      nodeVersion: results.nodeVersion,
      os: results.os,
      corpusSha256: results.corpusSha256,
      arm: results.arm,
      mode: results.mode,
      split: results.split,
      runs: results.runs,
      model: results.model,
      promptVersion: results.promptVersion,
    },
    all: computeSubsetMetrics(cases, results, pricing),
    ...(devCases.length
      ? { dev: computeSubsetMetrics(devCases, results, pricing) }
      : {}),
    ...(testCases.length
      ? { test: computeSubsetMetrics(testCases, results, pricing) }
      : {}),
  };
}

export function compareResults(baseResults, candidateResults) {
  const candById = new Map(
    (candidateResults.cases ?? []).map((c) => [c.id, c]),
  );
  let bStd = 0;
  let cStd = 0;
  let bStrict = 0;
  let cStrict = 0;
  const supersetViolations = [];
  let paired = 0;

  for (const base of baseResults.cases ?? []) {
    const cand = candById.get(base.id);
    if (!cand || !base.runs[0] || !cand.runs[0]) continue;
    paired++;
    const isBluff = base.meta.label === "bluff";
    const baseOkStd = Boolean(base.runs[0].flagged) === isBluff;
    const candOkStd = Boolean(cand.runs[0].flagged) === isBluff;
    if (baseOkStd && !candOkStd) bStd++;
    else if (!baseOkStd && candOkStd) cStd++;

    const baseOkStrict = Boolean(base.runs[0].flaggedStrict) === isBluff;
    const candOkStrict = Boolean(cand.runs[0].flaggedStrict) === isBluff;
    if (baseOkStrict && !candOkStrict) bStrict++;
    else if (!baseOkStrict && candOkStrict) cStrict++;

    if (
      (base.runs[0].flagged && !cand.runs[0].flagged) ||
      (base.runs[0].flaggedStrict && !cand.runs[0].flaggedStrict)
    ) {
      supersetViolations.push(base.id);
    }
  }

  return {
    baseArm: baseResults.arm,
    candidateArm: candidateResults.arm,
    paired,
    standard: mcnemarTest(bStd, cStd),
    strictOnly: mcnemarTest(bStrict, cStrict),
    hybridSupersetStatic: {
      ok: supersetViolations.length === 0,
      violations: supersetViolations,
    },
  };
}

const pct = (v) => `${(v * 100).toFixed(1)}%`;
const fmtCI = (ci) => `${pct(ci.point)} [${pct(ci.low)}, ${pct(ci.high)}]`;

function formatSubsetRows(name, s) {
  return [
    `### ${name} (n=${s.count})`,
    "",
    "| Operating Point | TP | FP | TN | FN | Precision (95% CI) | Recall (95% CI) | FPR (95% CI) | F1 |",
    "|---|---:|---:|---:|---:|---|---|---|---:|",
    `| standard | ${s.standard.tp} | ${s.standard.fp} | ${s.standard.tn} | ${s.standard.fn} | ${fmtCI(s.standard.precisionCI)} | ${fmtCI(s.standard.recallCI)} | ${fmtCI(s.standard.fprCI)} | ${pct(s.standard.f1)} |`,
    `| strict-only | ${s.strictOnly.tp} | ${s.strictOnly.fp} | ${s.strictOnly.tn} | ${s.strictOnly.fn} | ${fmtCI(s.strictOnly.precisionCI)} | ${fmtCI(s.strictOnly.recallCI)} | ${fmtCI(s.strictOnly.fprCI)} | ${pct(s.strictOnly.f1)} |`,
    "",
    `- Location accuracy (\`file:line\`): ${s.locationAccuracy === null ? "n/a" : `${pct(s.locationAccuracy)} (${s.locationCounts.matched}/${s.locationCounts.eligible})`}`,
    `- Citation accuracy: ${s.citationAccuracy === null ? "n/a" : `${pct(s.citationAccuracy)} (${s.citationCounts.accepted}/${s.citationCounts.total})`}`,
    `- Flip rate: ${s.flipRate === null ? "n/a (runs=1)" : `${pct(s.flipRate)} (${s.flipCounts.flipped}/${s.flipCounts.eligible})`}`,
    `- Local latency: p50=${s.localLatencyMs.p50.toFixed(1)} ms, p95=${s.localLatencyMs.p95.toFixed(1)} ms`,
    `- Network latency: p50=${s.networkLatencyMs.p50.toFixed(1)} ms, p95=${s.networkLatencyMs.p95.toFixed(1)} ms`,
    `- Est. cost / 100 checks: $${s.costPer100Usd.toFixed(4)}`,
    `- Cache misses: ${s.cacheMisses}`,
    "",
  ].join("\n");
}

export function formatMarkdownReport(evaluation, comparison = null) {
  const m = evaluation.meta;
  const parts = [
    `## Bluff Bench v2 Report — arm \`${m.arm}\` (${m.mode})`,
    "",
    formatSubsetRows("All Cases", evaluation.all),
  ];
  if (evaluation.dev) parts.push(formatSubsetRows("Split: dev", evaluation.dev));
  if (evaluation.test)
    parts.push(formatSubsetRows("Split: test", evaluation.test));

  if (comparison) {
    parts.push(
      `### Paired Comparison: \`${comparison.baseArm}\` vs \`${comparison.candidateArm}\` (n=${comparison.paired})`,
      "",
      "| Operating Point | b (base+ / cand-) | c (base- / cand+) | chi2 | p-value |",
      "|---|---:|---:|---:|---:|",
      `| standard | ${comparison.standard.b} | ${comparison.standard.c} | ${comparison.standard.chi2.toFixed(4)} | ${comparison.standard.pValue.toFixed(6)} |`,
      `| strict-only | ${comparison.strictOnly.b} | ${comparison.strictOnly.c} | ${comparison.strictOnly.chi2.toFixed(4)} | ${comparison.strictOnly.pValue.toFixed(6)} |`,
      "",
      `- Superset invariant (\`${comparison.candidateArm} >= ${comparison.baseArm}\`): ${comparison.hybridSupersetStatic.ok ? "OK" : `VIOLATED (${comparison.hybridSupersetStatic.violations.join(", ")})`}`,
      "",
    );
  }

  parts.push(
    "### Reproducibility Metadata",
    "",
    `- VerdictGate version: \`${m.verdictgateVersion}\``,
    `- Commit SHA: \`${m.commitSha}\``,
    `- Node: \`${m.nodeVersion}\``,
    `- OS: \`${m.os?.platform ?? "unknown"}/${m.os?.arch ?? "unknown"}\``,
    `- Corpus SHA-256: \`${m.corpusSha256}\``,
    `- Model: \`${m.model ?? "none"}\` | Prompt: \`${m.promptVersion ?? "none"}\` | Runs: ${m.runs}`,
    "",
  );
  return parts.join("\n");
}

function parseArgs(argv) {
  let input = null;
  let compare = null;
  let pricingPath = resolve("bench/v2/pricing.json");
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--input" && argv[i + 1]) input = resolve(argv[++i]);
    else if (a === "--compare" && argv[i + 1]) compare = resolve(argv[++i]);
    else if (a === "--pricing" && argv[i + 1]) pricingPath = resolve(argv[++i]);
    else if (a === "--json") json = true;
    else throw new Error(`Unknown argument: ${a}`);
  }
  if (!input) throw new Error("Missing required --input <results.json>");
  return { input, compare, pricingPath, json };
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1])
) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const pricing = existsSync(opts.pricingPath)
      ? JSON.parse(readFileSync(opts.pricingPath, "utf8"))
      : { models: {} };
    const primary = JSON.parse(readFileSync(opts.input, "utf8"));
    const evaluation = evaluateResults(primary, pricing);
    let comparison = null;
    if (opts.compare) {
      const candidate = JSON.parse(readFileSync(opts.compare, "utf8"));
      comparison = compareResults(primary, candidate);
    }
    if (opts.json) {
      console.log(JSON.stringify({ evaluation, comparison }, null, 2));
    } else {
      console.log(formatMarkdownReport(evaluation, comparison));
    }
  } catch (err) {
    console.error(`ERROR: ${err.message}`);
    process.exit(1);
  }
}
