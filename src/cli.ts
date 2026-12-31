import { init, template } from "./adapters";
import { runCheckInSnapshot, runManifestUpdate } from "./cli/execute";
import {
  emitErrorReport,
  emitReport,
  resolveReportTarget,
  prepareReportTarget,
  validateReportFullPath,
  writeAuditReport,
} from "./cli/output";
import {
  createInitialCliState,
  helpText,
  parseCliOptions,
  resolveRepoContext,
  validateCommandArgs,
} from "./cli/plan";
import { killActiveGates } from "./gate/runner";
import { changes, git } from "./git/diff-reader";
import { detectIgnoredRootConfig, snapshot } from "./git/scope";
import { redact } from "./reporter/redact";
import type { SchemaV2Options } from "./reporter/schema-v2";

declare const __VERSION__: string;

const state = createInitialCliState(process.argv.slice(2));
let head: string | undefined;

async function main() {
  if (state.command === "-v" || state.command === "--version") {
    process.stdout.write(__VERSION__ + "\n");
    return;
  }
  parseCliOptions(state);
  if (!state.command || state.command === "--help" || state.flags.has("--help")) {
    console.log(helpText(__VERSION__));
    return;
  }
  validateCommandArgs(state);
  const reportDir = state.command === "check" ? resolveReportTarget(state.options) : undefined;
  const reportPath = state.options.get("--report-full");
  if (state.command !== "check") validateReportFullPath(reportPath);
  if (state.command === "manifest") {
    await runManifestUpdate(state.options);
    return;
  }
  process.chdir(git("rev-parse", "--show-toplevel").trimEnd());
  if (state.command === "init") {
    process.stdout.write(redact(init(state.flags).join("\n")) + "\n");
    return;
  }
  const ctx = resolveRepoContext(state);
  head = ctx.head;
  const {
    batches,
    skipped,
    changed,
    changedFiles,
    contextsByStage,
    fileContexts,
    addedFileMeta,
    diffSha256,
  } = changes(template("agents-snippet.md"), ctx.range);
  const ignoredConfig =
    !ctx.range.treeSha &&
    !state.options.has("--config") &&
    detectIgnoredRootConfig().detected;
  const dirtyConfig = ctx.dirtyConfig || ignoredConfig;
  if (
    dirtyConfig &&
    !batches.some((b) =>
      b.rows.some((r) => /^\.verdictgate\.json$/i.test(r.file)),
    )
  ) {
    batches.push({
      rows: [
        {
          file: ".verdictgate.json",
          line: 1,
          text: "",
          added: true,
          stage: "unstaged",
        },
      ],
      stage: "unstaged",
      isBootstrapConfig: false,
    });
  }
  const sets = batches.map((b) => b.rows);

  // Preserve unborn empty-index ERROR before empty-diff short-circuit.
  if (ctx.range.treeSha && !git("ls-files", "--stage", "-z")) {
    throw Error("Empty Git index");
  }
  const emptyDiff =
    (ctx.range.treeSha || ctx.range.baseSha) &&
    !dirtyConfig &&
    !changedFiles.length &&
    !batches.length;

  const onSigInt = () => {
    killActiveGates();
    process.exit(130);
  };
  const onSigTerm = () => {
    killActiveGates();
    process.exit(143);
  };
  if (!ctx.range.treeSha) {
    process.on("SIGINT", onSigInt);
    process.on("SIGTERM", onSigTerm);
  }
  const result = await snapshot(ctx.range.treeSha, (submodules, snapshotDeps) =>
    runCheckInSnapshot({
      state,
      range: ctx.range,
      submodules,
      snapshotDeps,
      emptyDiff: Boolean(emptyDiff),
      hook: ctx.hook,
      batches,
      contextsByStage,
      sets,
      skipped,
      changed,
      changedFiles,
      fileContexts,
      addedFileMeta,
    }),
  ).finally(() => {
    if (!ctx.range.treeSha) {
      process.off("SIGINT", onSigInt);
      process.off("SIGTERM", onSigTerm);
    }
  });

  let finalData = result.data;
  let semanticBlock: SchemaV2Options["semantic"];
  if (state.flags.has("--semantic") || state.flags.has("--semantic-dry-run")) {
    const { runSemantic, formatDryRunSummary } = await import(
      "./semantic/index.js"
    );
    const dryRun = state.flags.has("--semantic-dry-run");
    const sem = await runSemantic({
      base: result.data,
      sets,
      changedFiles,
      fileContexts,
      dryRun,
    });
    finalData = sem.receipt;
    semanticBlock = sem.semantic;
    if (dryRun && !(state.flags.has("--json") && state.schemaVersion === 2)) {
      process.stderr.write(
        formatDryRunSummary(sem.payload, sem.semantic) + "\n",
      );
    }
  }

  const coverageSkipped = [...skipped, ...result.manifestExcluded];
  const v2Opts: SchemaV2Options = {
    version: __VERSION__,
    scope: ctx.scopeVal,
    head,
    strict: state.flags.has("--strict"),
    evidenceFresh: result.evidenceFresh,
    evidence: result.evidence,
    diffSha256,
    workingTreeClean: ctx.workingTreeClean,
    executionSource: ctx.executionSource,
    configSource: result.configSource,
    configSha256: result.configSha256,
    baseSha: ctx.range.baseSha ?? null,
    headSha: ctx.range.headSha ?? null,
    treeSha: ctx.range.treeSha ?? null,
    skipped: coverageSkipped,
    filesScanned: result.filesScanned,
    filesSkipped: result.filesSkipped,
    executionSkipped: result.executionSkipped,
    requiredGatesConfig: result.requiredGatesConfig,
    completeness: result.completeness,
    submodulesDetected: result.submodulesDetected,
    parseConfidence: result.parseConfidence,
    packageCoverage: result.packageCoverage,
    ...(semanticBlock ? { semantic: semanticBlock } : {}),
  };
  prepareReportTarget(reportPath, reportDir);
  writeAuditReport(
    reportPath,
    state.schemaVersion,
    finalData,
    v2Opts,
    {
      version: __VERSION__,
      scopeName: ctx.scopeName,
      workingTreeClean: ctx.workingTreeClean,
      executionSource: ctx.executionSource,
      range: ctx.range,
      diffSha256,
      skipped: coverageSkipped,
    },
  );
  emitReport(state, finalData, head, ctx.scopeName, ctx.range.treeSha, v2Opts);
}

main().catch((e) => {
  emitErrorReport(state, e, head, __VERSION__);
});
