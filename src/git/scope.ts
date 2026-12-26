import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { delimiter, join } from "node:path";
import { tmpdir } from "node:os";
import { git } from "./diff-reader";
import {
  cleanupSnapshotLinks,
  collectDirtyOutsideIndex,
  prepareSnapshotDeps,
  type SnapshotDepsState,
} from "./snapshot-deps";

export function scope(staged: boolean, base?: string, audit = false) {
  if (staged && base) throw Error("--base and --staged are mutually exclusive");
  const resolveCommit = (ref: string) =>
    git("rev-parse", "--verify", "--end-of-options", ref + "^{commit}").trim();
  let headSha;
  if (staged || base || audit)
    try {
      headSha = resolveCommit("HEAD");
    } catch (e) {
      if (base || !git("symbolic-ref", "HEAD").trim()) throw e;
    }
  const baseSha = base ? resolveCommit(base) : undefined;
  const start =
    baseSha && headSha ? git("merge-base", baseSha, headSha).trim() : undefined;
  const treeSha = staged ? git("write-tree").trim() : undefined;
  return { headSha, baseSha, start, treeSha };
}
export type Scope = ReturnType<typeof scope>;

export function detectSubmodules(entries: string): string[] {
  const subs: string[] = [];
  for (const rec of entries.split("\0")) {
    if (!rec.startsWith("160000 ")) continue;
    const tab = rec.indexOf("\t");
    if (tab > 0) subs.push(rec.slice(tab + 1));
  }
  return subs;
}

export async function snapshot<T>(
  tree: string | undefined,
  run: (submodules: string[], snapshotDeps?: SnapshotDepsState) => Promise<T>,
) {
  if (!tree) return run(detectSubmodules(git("ls-files", "--stage", "-z")));
  const cwd = process.cwd();
  const dirtyOutsideIndex = collectDirtyOutsideIndex();
  const dir = mkdtempSync(join(tmpdir(), "vg-index-"));
  const work = join(dir, "work");
  const saved = { ...process.env };
  const pathKey =
    Object.keys(saved).find((k) => k.toLowerCase() === "path") ?? "PATH";
  let depsState: SnapshotDepsState | undefined;
  try {
    mkdirSync(work);
    // Pin checkout to the same immutable tree even if another process stages files.
    process.env.GIT_INDEX_FILE = join(dir, "index");
    git("read-tree", tree);
    const entries = git("ls-files", "--stage", "-z");
    if (!entries) throw Error("Empty Git index");
    if (/(?:^|\0)120000 /.test(entries))
      throw Error("Snapshot cannot safely export symlinks");
    const submodules = detectSubmodules(entries);
    git(
      "checkout-index",
      "--all",
      "--prefix=" + work.replaceAll("\\", "/") + "/",
    );
    depsState = prepareSnapshotDeps(cwd, work, entries, dirtyOutsideIndex);
    for (const key of Object.keys(process.env))
      if (/^(GIT_|PYTHONPATH$|NODE_PATH$|INIT_CWD$)/i.test(key))
        delete process.env[key];
    if (depsState.binPaths.length > 0) {
      const currentPath = process.env[pathKey] ?? "";
      process.env[pathKey] = [...depsState.binPaths, currentPath]
        .filter(Boolean)
        .join(delimiter);
    }
    process.chdir(work);
    process.env.PWD = work;
    return await run(submodules, depsState);
  } finally {
    process.chdir(cwd);
    if (depsState) cleanupSnapshotLinks(depsState.createdLinks);
    for (const key of ["PWD", "GIT_INDEX_FILE"])
      if (!(key in saved)) delete process.env[key];
    if (!(pathKey in saved)) delete process.env[pathKey];
    Object.assign(process.env, saved);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

export function checkoutState(
  base: boolean,
  execute: boolean,
  external: boolean,
) {
  const status = (...paths: string[]) =>
    git(
      "status",
      "--porcelain=v1",
      "-z",
      "--untracked-files=all",
      "--",
      ...paths,
    );
  const raw = status();
  const workingTreeClean = !raw;
  if (base && execute && !workingTreeClean)
    throw Error(
      "--base runs gates on this checkout. Clean working tree required for headSha. Use git stash -u, a clean checkout or --fast/--no-exec for static scan.",
    );
  return {
    workingTreeClean,
    dirtyConfig:
      !external &&
      raw
        .split("\0")
        .some(
          (s) =>
            /^\.verdictgate\.json$/i.test(s.slice(3)) ||
            /^\.verdictgate\.json$/i.test(s),
        ),
  };
}
