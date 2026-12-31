import { resolve } from "node:path";
import { hookChanged } from "../adapters/hook-installer";
import { template } from "../adapters";
import { configWithProvenance } from "../config";
import { DEFAULT_MANIFEST_PATH } from "../gate/manifest";
import { checkoutState, scope, type Scope } from "../git/scope";
import type { Config, Line, Receipt } from "../types";

export type CliState = {
  command: string | undefined;
  args: string[];
  flags: Set<string>;
  baseRequested: boolean;
  mode: Receipt["mode"];
  fast: boolean;
  schemaVersion: 1 | 2;
  options: Map<string, string>;
};

export function createInitialCliState(argv: string[]): CliState {
  const [command, ...args] = argv;
  const flags = new Set(args);
  const baseRequested = args.some(
    (a) => a === "--base" || a.startsWith("--base="),
  );
  const mode: Receipt["mode"] = flags.has("--fast")
    ? "fast"
    : flags.has("--no-exec")
      ? "no-exec"
      : "full";
  const fast = flags.has("--fast") || flags.has("--no-exec");
  return {
    command,
    args,
    flags,
    baseRequested,
    mode,
    fast,
    schemaVersion: 1,
    options: new Map<string, string>(),
  };
}

export function helpText(version: string): string {
  return (
    "verdictgate " +
    version +
    "\n  check [--json] [--schema 1|2] [--fast | --no-exec] [--strict] [--config path] [--staged | --base ref] [--report-full path | --report-dir dir] [--all-findings] [--check-manifest] [--semantic | --semantic-dry-run]\n  manifest update [--config path]\n  init [--all | --skill --agents-md --cursor] [--hook]"
  );
}

export function parseCliOptions(state: CliState): void {
  const { command, args, options } = state;
  if (command !== "check" && command !== "manifest") return;
  for (let i = 0; i < args.length; i++) {
    const key = args[i].split("=")[0];
    if (!["--config", "--base", "--report-full", "--report-dir", "--schema"].includes(key))
      continue;
    const separate = args[i] === key;
    const value = separate ? args[i + 1] : args[i].slice(key.length + 1);
    if (!value || value.startsWith("-") || options.has(key))
      throw Error("Invalid or missing " + key);
    if (key === "--schema") {
      if (value !== "1" && value !== "2")
        throw Error("Invalid --schema value: expected 1 or 2");
      state.schemaVersion = value === "2" ? 2 : 1;
      options.set(key, value);
    } else {
      options.set(key, key === "--base" ? value : resolve(value));
    }
    args.splice(i--, separate ? 2 : 1);
  }
}

export function validateCommandArgs(state: CliState): void {
  const { command, args, flags } = state;
  if (flags.has("--fast") && flags.has("--no-exec"))
    throw Error("--fast and --no-exec are mutually exclusive");
  if (new Set(args).size !== args.length) throw Error("Duplicate flag");
  if (command === "manifest") {
    if (state.options.has("--report-dir"))
      throw Error("--report-dir is only available with check");
    if (args.length !== 1 || args[0] !== "update")
      throw Error("Usage: verdictgate manifest update [--config path]");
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
          "--semantic",
          "--semantic-dry-run",
        ]
      : ["--all", "--hook", "--skill", "--agents-md", "--cursor"];
  if (
    !command ||
    !["init", "check"].includes(command) ||
    args.some((a) => !valid.includes(a))
  )
    throw Error("Invalid arguments. See --help");
}

export type RepoContext = {
  range: Scope;
  head: string | undefined;
  workingTreeClean: boolean;
  dirtyConfig: boolean;
  hook: boolean;
  scopeName: "staged" | "base" | "working-tree";
  scopeVal: "worktree" | "staged" | "base";
  executionSource: string;
};

export function scopeOf(input: {
  staged?: boolean;
  base?: boolean;
}): "staged" | "base" | "worktree" {
  return input.staged ? "staged" : input.base ? "base" : "worktree";
}

export function scopeNameOf(
  s: "staged" | "base" | "worktree",
): "staged" | "base" | "working-tree" {
  return s === "worktree" ? "working-tree" : s;
}

export function resolveRepoContext(state: CliState): RepoContext {
  const { flags, options, fast } = state;
  const range = scope(
    flags.has("--staged"),
    options.get("--base"),
    options.has("--report-full") || flags.has("--json"),
  );
  const head = range.headSha?.slice(0, 7);
  const { workingTreeClean, dirtyConfig } = checkoutState(
    !!range.baseSha,
    !fast,
    options.has("--config"),
  );
  const hook =
    !range.treeSha && !range.baseSha && hookChanged(template("pre-commit.sh"));
  const scopeVal = scopeOf({
    staged: Boolean(range.treeSha),
    base: Boolean(range.baseSha),
  });
  const scopeName = scopeNameOf(scopeVal);
  const executionSource = range.treeSha
    ? "staged-snapshot"
    : range.baseSha && !fast
      ? "head-verified-worktree"
      : "working-tree";
  return {
    range,
    head,
    workingTreeClean,
    dirtyConfig,
    hook,
    scopeName,
    scopeVal,
    executionSource,
  };
}

export type LoadedCheckSettings = {
  unsafe: boolean;
  configSource: "external" | "repo" | "default";
  configSha256: string | null;
  settings: Config;
  manifestPath: string;
  protectedManifests: Set<string>;
  required: boolean;
  canonical: (name: string) => string;
};

export function loadCheckSettings(
  sets: Line[][],
  external: string | undefined,
  flags: Set<string>,
): LoadedCheckSettings {
  const unsafe = sets.some((rows) =>
    rows.some((r) => /^\.verdictgate\.json$/i.test(r.file)),
  );
  const { settings, configSha256 } =
    unsafe && !external
      ? { settings: { allowlist: [], timeoutMs: 60000 }, configSha256: null }
      : configWithProvenance(external);
  const configSource = external ? "external" : configSha256 ? "repo" : "default";
  const manifestPath = settings.manifest?.path ?? DEFAULT_MANIFEST_PATH;
  // Custom manifests may not have a source extension or any textual diff rows.
  const canonical = (name: string) =>
    resolve(name.replaceAll("\\", "/")).toLowerCase();
  const protectedManifests = new Set(
    [DEFAULT_MANIFEST_PATH, manifestPath].map(canonical),
  );
  const required =
    flags.has("--check-manifest") || settings.manifest?.enforce === true;
  return {
    unsafe,
    configSource,
    configSha256,
    settings,
    manifestPath,
    protectedManifests,
    required,
    canonical,
  };
}
