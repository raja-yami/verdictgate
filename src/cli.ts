import { checkoutState, scope, snapshot } from "./git/scope";
import { resolve } from "node:path";
import { existsSync, writeFileSync } from "node:fs";
import { init, template } from "./adapters";
import { config } from "./config";
import { git, changes } from "./git/diff-reader";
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
import type { Receipt, ExitCode, PackageCoverage } from "./types";

import { sanitize, redact } from "./reporter/redact";
let head: string | undefined;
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
function report(receipt: Receipt, scope = "working-tree", tree?: string) {
  receipt = sanitize({
    ...receipt,
    scope: flags.has("--staged")
      ? "staged"
      : baseRequested
        ? "base"
        : "worktree",
    head,
  });
  const exit: ExitCode =
    receipt.status === "ERROR" ? 2 : receipt.status === "BLOCKED" ? 1 : 0;
  process.exitCode = exit;
  const output = flags.has("--json")
    ? flags.has("--all-findings")
      ? JSON.stringify(receipt)
      : json(receipt)
    : terminal(receipt, scope, tree);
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
      if (!["--config", "--base", "--report-full"].includes(key)) continue;
      const separate = args[i] === key;
      const value = separate ? args[i + 1] : args[i].slice(key.length + 1);
      if (!value || value.startsWith("-") || options.has(key))
        throw Error("Invalid or missing " + key);
      options.set(key, key === "--base" ? value : resolve(value));
      args.splice(i--, separate ? 2 : 1);
    }
  }
  if (!command || command === "--help" || flags.has("--help")) {
    console.log(
      "verdictgate " +
        __VERSION__ +
        "\n  check [--json] [--fast | --no-exec] [--strict] [--config path] [--staged | --base ref] [--report-full path] [--all-findings] [--check-manifest]\n  manifest update [--config path]\n  init [--all | --skill --agents-md --cursor] [--hook]",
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
    const saved = saveManifest(gates, manifestPath);
    process.stdout.write(
      redact(`Updated ${manifestPath} (${Object.keys(saved.gates).length} gate(s))`) + "\n",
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
    !sets.some((rows) => rows.some((r) => r.file === ".verdictgate.json"))
  )
    sets.push([{ file: ".verdictgate.json", line: 1, text: "", added: true }]);

  const writeAudit = (
    data: Receipt,
    configSource: string,
    packageCoverage?: PackageCoverage,
    parseConfidence: "structural" | "heuristic" = "structural",
  ) => {
    const path = options.get("--report-full");
    if (!path) return;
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
      scope: scopeName,
      workingTreeClean,
      executionSource: range.treeSha
        ? "staged-snapshot"
        : range.baseSha && !fast
          ? "head-verified-worktree"
          : "working-tree",
      configSource,
      baseSha: range.baseSha ?? null,
      headSha: range.headSha ?? null,
      treeSha: range.treeSha ?? null,
      diffSha256,
      parseConfidence,
      coverage: {
        evaluated: ["scanner", ...names],
        notEvaluated,
        skipped,
        changedPackages: packageCoverage?.changedPackages ?? [],
        verifiedPackages: packageCoverage?.verifiedPackages ?? [],
        unverifiedPackages: packageCoverage?.unverifiedPackages ?? [],
        missingRequiredGates: packageCoverage?.missingRequiredGates ?? [],
        complete: packageCoverage?.complete ?? notEvaluated.length === 0,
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
  if (
    (range.treeSha || range.baseSha) &&
    !dirtyConfig &&
    changedFiles.length === 0 &&
    sets.length === 0
  ) {
    const external = options.get("--config");
    const configSource = external
      ? "external"
      : existsSync(".verdictgate.json")
        ? "repo"
        : "default";
    const emptyNote = range.treeSha
      ? "No staged changes"
      : "No changes against base";
    const data = receipt(mode, [], [], flags.has("--strict"), emptyNote, 0);
    writeAudit(data, configSource);
    report(data, scopeName, range.treeSha);
    return;
  }

  const result = await snapshot(range.treeSha, async () => {
    const unsafe = sets.some((rows) =>
      rows.some((r) => r.file === ".verdictgate.json"),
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
    const maxBinaryBytes = settings.hygiene?.maxBinaryBytes ?? 524288;
    if (settings.rules?.LARGE_BINARY_OR_ARCHIVE !== "off") {
      for (const meta of addedFileMeta) {
        if (settings.allowlist.some((p) => matchGlob(p, meta.file))) continue;
        const flagged =
          meta.isArchive ||
          (maxBinaryBytes > 0 && meta.isBinary && (meta.size ?? 0) > maxBinaryBytes);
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
    const gates =
      fast || unsafe
        ? []
        : await execute(
            settings,
            changed,
            flags.has("--strict"),
            changedFiles,
            process.cwd(),
          );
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
      const manifestPath = settings.manifest?.path ?? DEFAULT_MANIFEST_PATH;
      const shouldCheckManifest =
        flags.has("--check-manifest") ||
        settings.manifest?.enforce === true ||
        existsSync(manifestPath);
      if (shouldCheckManifest) {
        const manifest = loadManifest(manifestPath);
        if (manifest) {
          findings.push(
            ...checkManifest(
              manifest,
              gates,
              settings.manifest?.enforce === true,
            ),
          );
        }
      }
    }
    findings = applyWaivers(findings, settings.waivers);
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
    return {
      configSource,
      packageCoverage,
      parseConfidence,
      data: receipt(
        mode,
        findings,
        gates,
        flags.has("--strict"),
        note,
        skipped.length,
      ),
    };
  });
  const { data, configSource, packageCoverage, parseConfidence } = result;
  writeAudit(data, configSource, packageCoverage, parseConfidence);
  report(data, scopeName, range.treeSha);
}
main().catch((e) => {
  if (!head && flags.has("--json")) {
    try {
      head = git("rev-parse", "--verify", "HEAD").trim().slice(0, 7);
    } catch {
      head = undefined; // no repository or unborn branch
    }
  }
  report(receipt(mode, [], [], false, String(e.message), 0, true));
});
