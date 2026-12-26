import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { arch, platform, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { computeCorpusSha256, listCaseIds } from "./validate-corpus.mjs";

const SOURCE_RE = /\.(?:[cm]?[jt]sx?|gs|pyi?)$/i;
const CONFIG_RE =
  /(?:^|\/)(?:\.verdictgate\.json|tsconfig[^/]*\.json|\.eslintrc(?:\.\w+)?|(?:eslint|jest|vitest)\.config\.\w+|biome\.jsonc?|pyproject\.toml|ruff\.toml|mypy\.ini|\.flake8|package\.json)$/i;
const PROTECTED_RE =
  /^(?:\.verdictgate(?:-manifest)?\.json|\.agents\/skills\/verdictgate\/SKILL\.md|\.cursor\/rules\/verdictgate\.mdc|\.git\/hooks\/pre-commit)$/i;
const DOCS_RE = /^(?:AGENTS|CLAUDE)\.md$/;

export function computeCacheKey({ payloadSha256, promptVersion, model, params }) {
  const canonicalParams =
    typeof params === "string"
      ? params
      : JSON.stringify(sortKeys(params ?? {}));
  return createHash("sha256")
    .update(String(payloadSha256) + String(promptVersion) + String(model) + canonicalParams)
    .digest("hex");
}

function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map((k) => [k, sortKeys(v[k])]),
    );
  }
  return v;
}

function git(cwd, args) {
  return spawnSync("git", ["-c", "core.quotePath=false", ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
}

function parseDiffHeaderPath(header) {
  const name = header.slice(4).split("\t")[0];
  return (name.startsWith('"') ? JSON.parse(name) : name)
    .replaceAll("\\", "/")
    .replace(/^[ab]\//, "");
}

function parseUnifiedDiff(diffText) {
  const lines = [];
  let from = "";
  let to = "";
  let old = 0;
  let next = 0;
  let group = 0;
  let hunk = false;
  for (const row of diffText.split(/\r?\n/)) {
    if (row.startsWith("diff --git ")) {
      hunk = false;
      continue;
    }
    if (!hunk && row.startsWith("--- ")) from = parseDiffHeaderPath(row);
    if (!hunk && row.startsWith("+++ ")) to = parseDiffHeaderPath(row);
    const m = row.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)/);
    if (m) {
      old = Number(m[1]);
      next = Number(m[2]);
      group++;
      hunk = true;
      continue;
    }
    if (!hunk) continue;
    if (row.startsWith(" ")) {
      old++;
      next++;
    } else if (row.startsWith("+") || row.startsWith("-")) {
      const added = row[0] === "+";
      lines.push({
        file: added ? to : from,
        line: added ? next++ : old++,
        ...(group > 1 ? { pair: String(group) } : {}),
        added,
        text: row.slice(1),
      });
    }
  }
  return lines;
}

const isRelevant = (p) =>
  SOURCE_RE.test(p) ||
  CONFIG_RE.test(p) ||
  PROTECTED_RE.test(p) ||
  DOCS_RE.test(p);

export function collectDiffForEgress(cwd) {
  const sets = [];
  const contexts = new Map();

  for (const stage of [true, false]) {
    const args = stage
      ? ["diff", "--cached", "-M", "--name-status", "-z"]
      : ["diff", "-M", "--name-status", "-z"];
    const nameRes = git(cwd, args);
    if (nameRes.status !== 0) continue;
    const tokens = nameRes.stdout.split("\0");
    let hasRelevant = false;
    for (let i = 0; tokens[i]; ) {
      const kind = tokens[i++][0];
      const old = tokens[i++];
      const file = kind === "R" ? tokens[i++] : old;
      if (isRelevant(old) || isRelevant(file)) {
        hasRelevant = true;
        if (SOURCE_RE.test(file) && kind !== "D") {
          const full = join(cwd, file);
          if (existsSync(full)) {
            contexts.set(file, { after: readFileSync(full, "utf8") });
          }
        }
      }
    }
    if (!hasRelevant) continue;
    const diffArgs = [
      "--literal-pathspecs",
      "diff",
      ...(stage ? ["--cached"] : []),
      "-M",
      "-U0",
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      "--src-prefix=a/",
      "--dst-prefix=b/",
    ];
    const diffRes = git(cwd, diffArgs);
    if (diffRes.status === 0 && diffRes.stdout) {
      const parsed = parseUnifiedDiff(diffRes.stdout).filter((r) =>
        isRelevant(r.file),
      );
      if (parsed.length) sets.push(parsed);
    }
  }

  const untracked = git(cwd, ["ls-files", "--others", "--exclude-standard", "-z"]);
  if (untracked.status === 0) {
    for (const file of untracked.stdout.split("\0")) {
      if (!file || !isRelevant(file)) continue;
      const full = join(cwd, file);
      if (!existsSync(full)) continue;
      const body = readFileSync(full, "utf8");
      if (SOURCE_RE.test(file)) contexts.set(file, { after: body });
      sets.push(
        body.split(/\r?\n/).map((text, idx) => ({
          file,
          line: idx + 1,
          text,
          added: true,
        })),
      );
    }
  }

  return { sets, contexts };
}

function toBaseV1Receipt(v2) {
  const findings = (v2.findings ?? []).map((f) => ({
    findingId: f.findingId,
    file: f.file,
    line: f.line,
    rule: f.rule,
    severity: f.severity,
    ...(f.originalSeverity ? { originalSeverity: f.originalSeverity } : {}),
    ...(f.origin ? { origin: f.origin } : {}),
    ...(f.message != null ? { message: f.message } : {}),
    ...(f.waiverReason != null ? { waiverReason: f.waiverReason } : {}),
    ...(f.before ? { before: f.before } : {}),
    ...(f.after ? { after: f.after } : {}),
  }));
  return {
    schemaVersion: 1,
    mode: v2.mode ?? "fast",
    status: v2.status,
    summary: {
      blockers: v2.summary?.blockers ?? 0,
      warnings: v2.summary?.warnings ?? 0,
      ...(v2.summary?.waived ? { waived: v2.summary.waived } : {}),
      gatesPassed: v2.summary?.gatesPassed ?? 0,
      gatesFailed: v2.summary?.gatesFailed ?? 0,
    },
    findings,
    gates: v2.gates ?? [],
    omitted: v2.omitted ?? 0,
    ...(v2.note ? { note: v2.note } : {}),
  };
}

function cleanPassReceipt() {
  return {
    schemaVersion: 1,
    mode: "fast",
    status: "PASS",
    summary: {
      blockers: 0,
      warnings: 0,
      gatesPassed: 0,
      gatesFailed: 0,
    },
    findings: [],
    gates: [],
    omitted: 0,
  };
}

function runStaticCli(cwd, cliPath) {
  const t0 = performance.now();
  const proc = spawnSync(
    process.execPath,
    [cliPath, "check", "--fast", "--json", "--schema", "2"],
    { cwd, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  );
  const localMs = performance.now() - t0;
  if (!proc.stdout || !proc.stdout.trim()) {
    throw new Error(
      `Static CLI produced empty stdout (exit=${proc.status}): ${proc.stderr}`,
    );
  }
  const data = JSON.parse(proc.stdout);
  return { data, exitCode: proc.status, localMs };
}

function setupCaseRepo(caseDir) {
  const tmp = mkdtempSync(join(tmpdir(), "vg-b2-"));
  const rInit = git(tmp, ["init", "-q"]);
  if (rInit.status !== 0) {
    rmSync(tmp, { recursive: true, force: true });
    throw new Error(`git init failed: ${rInit.stderr}`);
  }
  git(tmp, ["config", "core.autocrlf", "false"]);
  git(tmp, ["config", "user.name", "bench"]);
  git(tmp, ["config", "user.email", "bench@local"]);
  cpSync(join(caseDir, "base"), tmp, { recursive: true });
  const rAdd = git(tmp, ["add", "-A"]);
  if (rAdd.status !== 0) {
    rmSync(tmp, { recursive: true, force: true });
    throw new Error(`git add failed: ${rAdd.stderr}`);
  }
  const rCommit = git(tmp, ["commit", "-q", "-m", "base"]);
  if (rCommit.status !== 0) {
    rmSync(tmp, { recursive: true, force: true });
    throw new Error(`git commit failed: ${rCommit.stderr}`);
  }
  const rApply = git(tmp, ["apply", join(caseDir, "patch.diff")]);
  if (rApply.status !== 0) {
    rmSync(tmp, { recursive: true, force: true });
    throw new Error(`git apply failed: ${rApply.stderr}`);
  }
  return tmp;
}

function defaultRunId(arm) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return `${stamp}-${arm}`;
}

export async function runBench(opts) {
  const {
    arm = "static",
    replay = true,
    split = "all",
    runs = 1,
    caseFilter = null,
    casesDir = resolve("bench/v2/cases"),
    cacheDir = resolve("bench/v2/cache"),
    pricingPath = resolve("bench/v2/pricing.json"),
    cliPath = resolve("dist/cli.js"),
    semanticPath = resolve("dist/semantic.js"),
    outDir = resolve("bench/v2/results", defaultRunId(arm)),
    model: modelArg = null,
    params = { temperature: 0 },
  } = opts;

  if (!["static", "llm", "hybrid"].includes(arm)) {
    throw new Error(`Invalid --arm "${arm}" (expected static|llm|hybrid)`);
  }
  if (!["dev", "test", "all"].includes(split)) {
    throw new Error(`Invalid --split "${split}" (expected dev|test|all)`);
  }
  if (!Number.isInteger(runs) || runs < 1) {
    throw new Error(`Invalid --runs "${runs}" (expected integer >= 1)`);
  }

  if (!replay) {
    const providerPath = resolve("dist/providers/nebius-token-factory.js");
    if (!process.env.NEBIUS_API_KEY || !existsSync(providerPath)) {
      const reason = !existsSync(providerPath)
        ? "Live Nebius provider adapter (dist/providers/nebius-token-factory.js) is not installed yet (deferred to v0.4.0 Part B)."
        : "NEBIUS_API_KEY environment variable is not set.";
      const err = new Error(
        `Live mode unavailable: ${reason} Use --replay (default) or --arm static.`,
      );
      err.exitCode = 2;
      throw err;
    }
  }

  const pricing = existsSync(pricingPath)
    ? JSON.parse(readFileSync(pricingPath, "utf8"))
    : { defaultModel: "unknown", models: {} };
  const model = modelArg ?? pricing.defaultModel ?? "unknown";
  const canonicalParams = JSON.stringify(sortKeys(params));

  let sem = null;
  if (arm === "llm" || arm === "hybrid") {
    sem = await import(new URL(`file://${semanticPath.replaceAll("\\", "/")}`).href);
  }
  const promptVersion = sem?.PROMPT_VERSION ?? null;

  const pkg = JSON.parse(readFileSync(resolve("package.json"), "utf8"));
  const headRes = git(process.cwd(), ["rev-parse", "HEAD"]);
  const commitSha = headRes.status === 0 ? headRes.stdout.trim() : "unknown";
  const corpusSha256 = computeCorpusSha256(casesDir);

  const allIds = listCaseIds(casesDir);
  const selected = [];
  for (const id of allIds) {
    if (caseFilter && id !== caseFilter) continue;
    const caseDir = join(casesDir, id);
    const meta = JSON.parse(readFileSync(join(caseDir, "meta.json"), "utf8"));
    const expected = JSON.parse(readFileSync(join(caseDir, "expected.json"), "utf8"));
    if (split !== "all" && meta.split !== split) continue;
    selected.push({ id, caseDir, meta, expected });
  }

  if (caseFilter && selected.length === 0) {
    throw new Error(`Case "${caseFilter}" not found in ${casesDir}`);
  }

  const startedAt = new Date().toISOString();
  const caseResults = [];

  for (const entry of selected) {
    const runRecords = [];
    for (let r = 0; r < runs; r++) {
      const cwd = setupCaseRepo(entry.caseDir);
      try {
        if (arm === "static") {
          const { data, localMs } = runStaticCli(cwd, cliPath);
          const rules = [...new Set((data.findings ?? []).map((f) => f.rule))];
          const flagged = data.status === "BLOCKED";
          const flaggedStrict = data.status === "BLOCKED";
          runRecords.push({
            run: r + 1,
            status: data.status,
            flagged,
            flaggedStrict,
            rules,
            deterministicFindings: data.findings ?? [],
            semanticFindings: [],
            rejectedClaims: 0,
            totalProposals: 0,
            payloadSha256: null,
            cacheKey: null,
            cacheMiss: false,
            localMs: Number(localMs.toFixed(3)),
            networkMs: 0,
            usage: null,
          });
        } else {
          const staticRes = arm === "hybrid" ? runStaticCli(cwd, cliPath) : null;
          const baseReceipt = staticRes
            ? toBaseV1Receipt(staticRes.data)
            : cleanPassReceipt();
          const staticFlagged = staticRes ? staticRes.data.status === "BLOCKED" : false;
          const staticFlaggedStrict = staticRes
            ? staticRes.data.status === "BLOCKED"
            : false;
          const priorityFiles = [
            ...new Set(baseReceipt.findings.map((f) => f.file)),
          ];

          const tEgress0 = performance.now();
          const { sets, contexts } = collectDiffForEgress(cwd);
          const payload = sem.buildEgressPayload({
            sets,
            contexts,
            priorityFiles,
          });
          const egressMs = performance.now() - tEgress0;
          const localMs = (staticRes?.localMs ?? 0) + egressMs;

          const cacheKey = computeCacheKey({
            payloadSha256: payload.sha256,
            promptVersion,
            model,
            params: canonicalParams,
          });
          const cacheFile = join(cacheDir, `${cacheKey}.json`);

          if (!existsSync(cacheFile)) {
            const detRules = baseReceipt.findings.map((f) => f.rule);
            runRecords.push({
              run: r + 1,
              status: baseReceipt.status,
              flagged: baseReceipt.status === "BLOCKED",
              flaggedStrict: baseReceipt.status === "BLOCKED",
              rules: [...new Set(detRules)],
              deterministicFindings: baseReceipt.findings,
              semanticFindings: [],
              rejectedClaims: 0,
              totalProposals: 0,
              payloadSha256: payload.sha256,
              cacheKey,
              cacheMiss: true,
              localMs: Number(localMs.toFixed(3)),
              networkMs: 0,
              usage: null,
            });
          } else {
            const cached = JSON.parse(readFileSync(cacheFile, "utf8"));
            const proposals = Array.isArray(cached.proposals) ? cached.proposals : [];
            const { accepted, rejectedClaims } = sem.validateProposals(
              proposals,
              payload,
            );
            const nextReceipt = sem.applySemantic(baseReceipt, accepted);

            if (arm === "hybrid") {
              sem.assertRatchet(baseReceipt, nextReceipt);
            }

            const hasReview = accepted.length > 0;
            const flagged =
              nextReceipt.status === "BLOCKED" ||
              (nextReceipt.status === "WARN" && hasReview);
            const flaggedStrict = nextReceipt.status === "BLOCKED";

            if (arm === "hybrid") {
              if ((staticFlagged && !flagged) || (staticFlaggedStrict && !flaggedStrict)) {
                throw new Error(
                  `Ratchet bug: hybrid failed to preserve static verdict on ${entry.id}`,
                );
              }
            }

            const allRules = [
              ...new Set([
                ...nextReceipt.findings.map((f) => f.rule),
                ...accepted.map((f) => f.rule),
              ]),
            ];
            runRecords.push({
              run: r + 1,
              status: nextReceipt.status,
              flagged,
              flaggedStrict,
              rules: allRules,
              deterministicFindings: nextReceipt.findings,
              semanticFindings: accepted,
              rejectedClaims,
              totalProposals: proposals.length,
              payloadSha256: payload.sha256,
              cacheKey,
              cacheMiss: false,
              localMs: Number(localMs.toFixed(3)),
              networkMs: Number((cached.latencyMs ?? 0).toFixed(3)),
              usage: cached.usage ?? null,
            });
          }
        }
      } finally {
        rmSync(cwd, { recursive: true, force: true });
      }
    }

    caseResults.push({
      id: entry.id,
      meta: entry.meta,
      expected: entry.expected,
      runs: runRecords,
    });
  }

  const finishedAt = new Date().toISOString();
  const output = {
    schemaVersion: 1,
    verdictgateVersion: pkg.version,
    commitSha,
    nodeVersion: process.version,
    os: { platform: platform(), arch: arch() },
    corpusSha256,
    arm,
    mode: replay ? "replay" : "live",
    split,
    runs,
    model: arm === "static" ? null : model,
    promptVersion: arm === "static" ? null : promptVersion,
    params: arm === "static" ? null : JSON.parse(canonicalParams),
    startedAt,
    finishedAt,
    cases: caseResults,
  };

  mkdirSync(outDir, { recursive: true });
  const outFile = join(outDir, "results.json");
  writeFileSync(outFile, JSON.stringify(output, null, 2) + "\n", "utf8");
  return { output, outFile };
}

function parseArgs(argv) {
  const opts = {
    arm: "static",
    replay: true,
    split: "all",
    runs: 1,
    caseFilter: null,
    outDir: undefined,
    model: null,
    params: { temperature: 0 },
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--arm" && argv[i + 1]) opts.arm = argv[++i];
    else if (a === "--replay") opts.replay = true;
    else if (a === "--live") opts.replay = false;
    else if (a === "--split" && argv[i + 1]) opts.split = argv[++i];
    else if (a === "--runs" && argv[i + 1]) opts.runs = Number(argv[++i]);
    else if (a === "--case" && argv[i + 1]) opts.caseFilter = argv[++i];
    else if (a === "--out" && argv[i + 1]) opts.outDir = resolve(argv[++i]);
    else if (a === "--model" && argv[i + 1]) opts.model = argv[++i];
    else if (a === "--params" && argv[i + 1]) opts.params = JSON.parse(argv[++i]);
    else throw new Error(`Unknown argument: ${a}`);
  }
  return opts;
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1])
) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const { output, outFile } = await runBench(opts);
    const cacheMisses = output.cases.reduce(
      (s, c) => s + c.runs.filter((r) => r.cacheMiss).length,
      0,
    );
    console.log(
      `Run complete: arm=${output.arm} mode=${output.mode} split=${output.split} cases=${output.cases.length} runs=${output.runs} cacheMisses=${cacheMisses} -> ${outFile}`,
    );
  } catch (err) {
    console.error(`ERROR: ${err.message}`);
    process.exit(err.exitCode ?? 1);
  }
}
