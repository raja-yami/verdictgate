import { detectSubmodules, checkoutState, scope, snapshot } from "./git/scope";
import { basename, join, resolve } from "node:path";
import { existsSync, writeFileSync } from "node:fs";
import { init, template } from "./adapters";
import { config } from "./config";
import { git, changes } from "./git/diff-reader";
import { captureFingerprint } from "./git/freshness";
import { computePackageCoverage } from "./git/packages";
import { execute } from "./gate";
import {
  DEFAULT_MANIFEST_PATH,
  checkManifest,
  loadManifest,
  saveManifest,
} from "./gate/manifest";
import { hookChanged } from "./adapters/hook-installer";
import { receipt } from "./reporter/receipt";
import { registry } from "./scanner/registry";
declare const __VERSION__: string;
import { applyWaivers, scanWithMeta } from "./scanner";
import { matchGlob } from "./scanner/glob";
import { terminal } from "./reporter/terminal-reporter";
import { json } from "./reporter/json-reporter";
import { buildSchemaV2, type SchemaV2Options } from "./reporter/schema-v2";
import type { Receipt, ExitCode, PackageCoverage } from "./types";

import { sanitize, redact } from "./reporter/redact";
let head: string | undefined;
let schemaVersion: 1 | 2 = 1;
const [command, ...args] = process.argv.slice(2);
const flags = new Set(args);
const baseRequested = args.some(
  (a) => a === "--base" || a.startsWith("--base="),
);
const mode = flags.has("--fast")
  ? "fast"
  : flags.has("--no-exec")
    ? "no-exec"
    : "full";
const fast = flags.has("--fast") || flags.has("--no-exec");

function report(
  data: Receipt,
  scopeName = "working-tree",
  tree?: string,
  v2Opts?: SchemaV2Options,
) {
  const scopeVal: "staged" | "base" | "worktree" = flags.has("--staged")
    ? "staged"
    : baseRequested
      ? "base"
      : "worktree";
  const enriched = sanitize({
    ...data,
    scope: scopeVal,
    head,
  });
  const exit: ExitCode =
    enriched.status === "ERROR" ? 2 : enriched.status === "BLOCKED" ? 1 : 0;
  process.exitCode = exit;

  if (flags.has("--json") && schemaVersion === 2 && v2Opts) {
    process.stdout.write(
      JSON.stringify(buildSchemaV2(enriched, v2Opts)) + "\n",
    );
    return;
  }
  const output = flags.has("--json")
    ? flags.has("--all-findings")
      ? JSON.stringify(enriched)
      : json(enriched)
    : terminal(enriched, scopeName, tree);
  process.stdout.write(output + "\n");
}

async function main() {
  if (command === "-v" || command === "--version") {
    process.stdout.write(__VERSION__ + "\n");
    return;
  }
  const options = new Map<string, string>();
  if (command === "check" || command === "manifest") {
    for (let i = 0; i < args.length; i++) {
      const key = args[i].split("=")[0];
      if (!["--config", "--base", "--report-full", "--schema"].includes(key))
        continue;
      const separate = args[i] === key;
      const value = separate ? args[i + 1] : args[i].slice(key.length + 1);
      if (!value || value.startsWith("-") || options.has(key))
        throw Error("Invalid or missing " + key);
      if (key === "--schema") {
        if (value !== "1" && value !== "2")
          throw Error("Invalid --schema value: expected 1 or 2");
        schemaVersion = value === "2" ? 2 : 1;
        options.set(key, value);
      } else {
        options.set(key, key === "--base" ? value : resolve(value));
      }
      args.splice(i--, separate ? 2 : 1);
    }
  }
  if (!command || command === "--help" || flags.has("--help")) {
    console.log(
      "verdictgate " +
        __VERSION__ +
        "\n  check [--json] [--schema 1|2] [--fast | --no-exec] [--strict] [--config path] [--staged | --base ref] [--report-full path] [--all-findings] [--check-manifest]\n  manifest update [--config path]\n  init [--all | --skill --agents-md --cursor] [--hook]",
    );
    return;
  }
  if (flags.has("--fast") && flags.has("--no-exec"))
    throw Error("--fast and --no-exec are mutually exclusive");
  if (new Set(args).size !== args.length) throw Error("Duplicate flag");
  if (command === "manifest") {
    if (args.length !== 1 || args[0] !== "update")
      throw Error("Usage: verdictgate manifest update [--config path]");
    process.chdir(git("rev-parse", "--show-toplevel").trimEnd());
    const external = options.get("--config");
    const settings = config(external);
    const gates = await execute(settings, false, false, [], process.cwd());
    const manifestPath = settings.manifest?.path ?? DEFAULT_MANIFEST_PATH;
    if (gates.some((g) => g.error?.startsWith("INFRA:")))
      throw Error("Gate infrastructure failure");
    const testGates = gates.filter((g) => g.category === "test");
    if (
      !testGates.length ||
      testGates.some(
        (g) => g.exit !== 0 || g.error || !g.executedTestIds?.length,
      )
    )
      throw Error("Manifest requires successful test gates with test IDs");
    const saved = saveManifest(gates, manifestPath);
    process.stdout.write(
      redact(
        `Updated ${manifestPath} (${Object.keys(saved.gates).length} gate(s))`,
      ) + "\n",
    );
    return;
  }
  const valid =
    command === "check"
      ? [
          "--all-findings",
          "--staged",
          "--json",
          "--strict",
          "--fast",
          "--no-exec",
          "--check-manifest",
        ]
      : ["--all", "--hook", "--skill", "--agents-md", "--cursor"];
  if (
    !["init", "check"].includes(command) ||
    args.some((a) => !valid.includes(a))
  )
    throw Error("Invalid arguments. See --help");
  process.chdir(git("rev-parse", "--show-toplevel").trimEnd());
  if (command === "init") {
    process.stdout.write(redact(init(flags).join("\n")) + "\n");
    return;
  }
  const range = scope(
    flags.has("--staged"),
    options.get("--base"),
    options.has("--report-full") || flags.has("--json"),
  );
  head = range.headSha?.slice(0, 7);
  const { workingTreeClean, dirtyConfig } = checkoutState(
    !!range.baseSha,
    !fast,
    options.has("--config"),
  );
  const hook =
    !range.treeSha && !range.baseSha && hookChanged(template("pre-commit.sh"));
  const scopeName = range.treeSha
    ? "staged"
    : range.baseSha
      ? "base"
      : "working-tree";
  const scopeVal: "worktree" | "staged" | "base" = range.treeSha
    ? "staged"
    : range.baseSha
      ? "base"
      : "worktree";
  const executionSource = range.treeSha
    ? "staged-snapshot"
    : range.baseSha && !fast
      ? "head-verified-worktree"
      : "working-tree";
  const {
    sets,
    skipped,
    changed,
    changedFiles,
    fileContexts,
    addedFileMeta,
    diffSha256,
  } = changes(template("agents-snippet.md"), range);
  if (
    dirtyConfig &&
    !sets.some((rows) =>
      rows.some((r) => /^\.verdictgate\.json$/i.test(r.file)),
    )
  )
    sets.push([{ file: ".verdictgate.json", line: 1, text: "", added: true }]);

  const writeAudit = (data: Receipt, v2Opts: SchemaV2Options) => {
    const path = options.get("--report-full");
    if (!path) return;
    if (schemaVersion === 2) {
      writeFileSync(
        path,
        JSON.stringify(buildSchemaV2(data, v2Opts), null, 2) + "\n",
        { flag: "wx", mode: 0o600 },
      );
      return;
    }
    const names = [...new Set(data.gates.map((g) => g.category))];
    const notEvaluated = ["lint", "typecheck", "test"].filter(
      (name) => !names.some((n) => n === name),
    );
    const audit = {
      ...data,
      verdictgateVersion: __VERSION__,
      os: { platform: process.platform, arch: process.arch },
      runtime: process.version,
      strict: flags.has("--strict"),
      evidenceFresh: v2Opts.evidenceFresh,
      scope: scopeName,
      workingTreeClean,
      executionSource,
      configSource: v2Opts.configSource,
      baseSha: range.baseSha ?? null,
      headSha: range.headSha ?? null,
      treeSha: range.treeSha ?? null,
      diffSha256,
      parseConfidence: v2Opts.parseConfidence ?? "structural",
      coverage: {
        evaluated: ["scanner", ...names],
        notEvaluated,
        skipped,
        submodulesDetected: v2Opts.submodulesDetected ?? [],
        changedPackages: v2Opts.packageCoverage?.changedPackages ?? [],
        verifiedPackages: v2Opts.packageCoverage?.verifiedPackages ?? [],
        unverifiedPackages: v2Opts.packageCoverage?.unverifiedPackages ?? [],
        missingRequiredGates:
          v2Opts.packageCoverage?.missingRequiredGates ?? [],
        complete: v2Opts.packageCoverage?.complete ?? notEvaluated.length === 0,
        semanticCorrectness: "not_evaluated",
      },
      gates: data.gates.map((g) => ({
        testsRan: null,
        testsPassed: null,
        testsFailed: null,
        testsSkipped: null,
        expectedFailures: null,
        failedTestIds: [],
        errorTestIds: [],
        failedTestDetails: [],
        ...g,
        error: g.error ?? null,
      })),
    };
    writeFileSync(path, JSON.stringify(sanitize(audit), null, 2) + "\n", {
      flag: "wx",
      mode: 0o600,
    });
  };

  // Preserve unborn empty-index ERROR before empty-diff short-circuit.
  if (range.treeSha && !git("ls-files", "--stage", "-z")) {
    throw Error("Empty Git index");
  }
  const emptyDiff =
    (range.treeSha || range.baseSha) &&
    !dirtyConfig &&
    !changedFiles.length &&
    !sets.length;
  const result = await snapshot(range.treeSha, async (submodules) => {
    const unsafe = sets.some((rows) =>
      rows.some((r) => /^\.verdictgate\.json$/i.test(r.file)),
    );
    const external = options.get("--config");
    const configSource = external
      ? "external"
      : !unsafe && existsSync(".verdictgate.json")
        ? "repo"
        : "default";
    const settings =
      unsafe && !external
        ? { allowlist: [], timeoutMs: 60000 }
        : config(external);
    const manifestPath = settings.manifest?.path ?? DEFAULT_MANIFEST_PATH;
    // Custom manifests may not have a source extension or any textual diff rows.
    const canonical = (name: string) =>
      resolve(name.replaceAll("\\", "/")).toLowerCase();
    const protectedManifests = new Set(
      [DEFAULT_MANIFEST_PATH, manifestPath].map(canonical),
    );
    const required =
      flags.has("--check-manifest") || settings.manifest?.enforce === true;
    // Read before starting any gate, from the same snapshot as the configuration.
    let manifest: ReturnType<typeof loadManifest>;
    if (
      required ||
      (!emptyDiff && !fast && !unsafe && existsSync(manifestPath))
    ) {
      try {
        manifest = loadManifest(manifestPath);
      } catch (error) {
        // An invalid edit must still reach the protected-path finding.
        if (
          !required &&
          !changedFiles.some(
            (file) => canonical(file) === canonical(manifestPath),
          )
        )
          throw error;
      }
    }
    const missingManifest: import("./types").CheatFinding[] =
      required && !manifest
        ? [
            {
              file: manifestPath,
              line: 1,
              rule: "MISSING_BASELINE_TESTS",
              severity: "block",
              message: "Baseline manifest is missing, unreadable or invalid",
            },
          ]
        : [];
    if (emptyDiff) {
      const note = range.treeSha
        ? "No staged changes"
        : "No changes against base";
      return {
        configSource,
        packageCoverage: undefined,
        parseConfidence: "structural" as const,
        evidenceFresh: true,
        submodulesDetected: range.baseSha
          ? detectSubmodules(git("ls-tree", "-rz", range.headSha!))
          : submodules,
        data: receipt(
          mode,
          missingManifest,
          [],
          flags.has("--strict"),
          note,
          0,
        ),
      };
    }
    for (let i = skipped.length - 1; i >= 0; i--)
      if (settings.allowlist.some((p) => matchGlob(p, skipped[i])))
        skipped.splice(i, 1);
    let parseConfidence: "structural" | "heuristic" = "structural";
    let findings = sets.flatMap((rows) => {
      const fresh = new Set<string>();
      for (const [file, name] of [
        [".agents/skills/verdictgate/SKILL.md", "SKILL.md"],
        [".cursor/rules/verdictgate.mdc", "cursor-rule.mdc"],
      ]) {
        const lines = rows.filter((r) => r.file === file);
        if (
          lines.length &&
          lines.every((r, i) => r.added && r.line === i + 1) &&
          lines
            .map((r) => r.text)
            .join("\n")
            .trimEnd() === template(name).trimEnd()
        )
          fresh.add(file);
      }
      const res = scanWithMeta(
        rows.filter((r) => !fresh.has(r.file)),
        settings.allowlist,
        settings.allowedLintDisables,
        { fileContexts, rules: settings.rules },
      );
      if (res.parseConfidence === "heuristic") parseConfidence = "heuristic";
      return res.findings;
    });
    for (const file of changedFiles) {
      if (
        protectedManifests.has(canonical(file)) &&
        !findings.some(
          (f) => f.file === file && f.rule === "VERDICTGATE_TAMPERED",
        )
      )
        findings.push({
          file,
          line: 1,
          rule: "VERDICTGATE_TAMPERED",
          severity: "block",
        });
    }
    const maxBinaryBytes = settings.hygiene?.maxBinaryBytes ?? 524288;
    if (settings.rules?.LARGE_BINARY_OR_ARCHIVE !== "off") {
      for (const meta of addedFileMeta) {
        if (settings.allowlist.some((p) => matchGlob(p, meta.file))) continue;
        const flagged =
          meta.isArchive ||
          (maxBinaryBytes > 0 &&
            meta.isBinary &&
            (meta.size ?? 0) > maxBinaryBytes);
        if (!flagged) continue;
        const sev =
          settings.rules?.LARGE_BINARY_OR_ARCHIVE === "block"
            ? "block"
            : "warn";
        findings.push({
          file: meta.file,
          line: 1,
          rule: "LARGE_BINARY_OR_ARCHIVE",
          severity: sev,
          message: meta.isArchive
            ? "Added archive file"
            : `Added binary file (${meta.size} bytes) exceeds maxBinaryBytes (${maxBinaryBytes})`,
        });
      }
    }
    if (hook)
      findings.push({
        file: ".git/hooks/pre-commit",
        line: 1,
        rule: "VERDICTGATE_TAMPERED",
        severity: registry.VERDICTGATE_TAMPERED.severity,
      });

    // Evidence Freshness Guard: ignore ephemeral runtime caches & configured reportPath outputs.
    const ignoredReportPaths = (settings.gates ?? [])
      .filter((g) => g.reportPath)
      .map((g) => join(g.cwd ?? ".", g.reportPath!).replaceAll("\\", "/"));
    const shouldRunGates = !fast && !unsafe;
    const beforeFp =
      shouldRunGates && !range.treeSha
        ? captureFingerprint(ignoredReportPaths)
        : "";
    const gates = shouldRunGates
      ? await execute(
          settings,
          changed,
          flags.has("--strict"),
          changedFiles,
          process.cwd(),
        )
      : [];
    const afterFp =
      shouldRunGates && !range.treeSha
        ? captureFingerprint(ignoredReportPaths)
        : "";
    const evidenceFresh =
      !shouldRunGates || !!range.treeSha || beforeFp === afterFp;
    if (!evidenceFresh) {
      findings.push({
        file: ".",
        line: 1,
        rule: "STALE_EVIDENCE",
        severity: "block",
        message: "Repository files changed during gate execution",
      });
    }

    const missing =
      !fast && !unsafe && !gates.some((g) => g.category === "test");
    if (missing)
      findings.push({
        file: ".",
        line: 1,
        severity: "warn",
        rule: "NO_TEST_GATE",
      });
    let packageCoverage: PackageCoverage | undefined;
    if (!fast && !unsafe) {
      const cov = computePackageCoverage(
        changedFiles,
        process.cwd(),
        settings,
        gates,
        missing,
      );
      packageCoverage = cov.coverage;
      findings.push(...cov.findings);
      if (manifest)
        findings.push(
          ...checkManifest(
            manifest,
            gates,
            flags.has("--strict") || settings.manifest?.enforce === true,
          ),
        );
    }
    findings = applyWaivers(findings, settings.waivers);
    findings.push(...missingManifest);
    const note =
      [
        unsafe
          ? "Changed config ignored. Execution skipped."
          : fast
            ? "Static scan only"
            : missing
              ? "No test command detected"
              : null,
        skipped.length
          ? "Skipped oversized/binary or scan limit (" +
            skipped.length +
            "): " +
            skipped[0]
          : null,
      ]
        .filter(Boolean)
        .join(". ") || undefined;

    const totalSkippedTests = gates.reduce(
      (sum, g) => sum + (g.testsSkipped ?? 0),
      0,
    );
    const data = receipt(
      mode,
      findings,
      gates,
      flags.has("--strict"),
      note,
      skipped.length,
    );
    const reportPath = options.get("--report-full");
    data.strict = flags.has("--strict");
    if (packageCoverage && !packageCoverage.complete) data.incomplete = true;
    if (totalSkippedTests > 0) data.skipped = totalSkippedTests;
    if (reportPath) data.report = basename(reportPath);

    return {
      configSource,
      packageCoverage,
      parseConfidence,
      evidenceFresh,
      submodulesDetected: range.baseSha
        ? detectSubmodules(git("ls-tree", "-rz", range.headSha!))
        : submodules,
      data,
    };
  });

  const v2Opts: SchemaV2Options = {
    version: __VERSION__,
    scope: scopeVal,
    head,
    strict: flags.has("--strict"),
    evidenceFresh: result.evidenceFresh,
    diffSha256,
    workingTreeClean,
    executionSource,
    configSource: result.configSource,
    baseSha: range.baseSha ?? null,
    headSha: range.headSha ?? null,
    treeSha: range.treeSha ?? null,
    skipped,
    submodulesDetected: result.submodulesDetected,
    parseConfidence: result.parseConfidence,
    packageCoverage: result.packageCoverage,
  };
  writeAudit(result.data, v2Opts);
  report(result.data, scopeName, range.treeSha, v2Opts);
}
main().catch((e) => {
  if (!head && flags.has("--json")) {
    try {
      head = git("rev-parse", "--verify", "HEAD").trim().slice(0, 7);
    } catch {
      head = undefined; // no repository or unborn branch
    }
  }
  const strict = flags.has("--strict");
  report(
    receipt(mode, [], [], strict, String(e.message), 0, true),
    "working-tree",
    undefined,
    {
      version: __VERSION__,
      scope: flags.has("--staged")
        ? "staged"
        : baseRequested
          ? "base"
          : "worktree",
      head: head ?? "",
      strict,
      evidenceFresh: false,
      diffSha256: "",
      workingTreeClean: false,
      executionSource: "not_evaluated",
      configSource: "not_evaluated",
      baseSha: null,
      treeSha: null,
      headSha: null,
      skipped: [],
    },
  );
});
