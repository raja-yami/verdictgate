import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { delimiter, dirname, join, posix, win32 } from "node:path";
import { tmpdir } from "node:os";
import { killActiveGates } from "../gate/runner";
import { git } from "./diff-reader";
import {
  cleanupSnapshotLinks,
  collectDirtyOutsideIndex,
  hasRemainingSymlink,
  prepareSnapshotDeps,
  removeRemainingSymlinksUnder,
  type SnapshotDepsState,
} from "./snapshot-deps";

export type ValidatedSymlink = {
  linkPath: string;
  target: string;
  resolvedRel: string;
};

function isAbsoluteSymlinkTarget(target: string): boolean {
  return (
    target.startsWith("/") ||
    target.startsWith("\\") ||
    /^[a-zA-Z]:/.test(target) ||
    posix.isAbsolute(target) ||
    win32.isAbsolute(target)
  );
}

export function validateAndParseSnapshotSymlinks(
  entries: string,
  readBlob: (sha: string) => string,
): ValidatedSymlink[] {
  const byPath = new Map<string, { target: string; rawSha: string }>();
  for (const rec of entries.split("\0")) {
    if (!rec.startsWith("120000 ")) continue;
    const tab = rec.indexOf("\t");
    if (tab <= 0) continue;
    const meta = rec.slice(0, tab).split(/\s+/);
    const sha = meta[1];
    const linkPath = rec.slice(tab + 1).replaceAll("\\", "/");
    if (!sha || !linkPath) continue;
    const target = readBlob(sha);
    byPath.set(linkPath, { target, rawSha: sha });
  }
  if (byPath.size === 0) return [];

  const resolveStep = (linkPath: string, target: string): string => {
    if (!target || target.includes("\0") || isAbsoluteSymlinkTarget(target)) {
      throw Error(
        `Snapshot cannot safely export symlink "${linkPath}": target escapes repository`,
      );
    }
    const dir = posix.dirname(linkPath);
    const normTarget = target.replaceAll("\\", "/");
    const joined = dir === "." ? normTarget : dir + "/" + normTarget;
    const resolved = posix.normalize(joined);
    if (
      !resolved ||
      resolved === "." ||
      resolved === ".." ||
      resolved.startsWith("../") ||
      posix.isAbsolute(resolved)
    ) {
      throw Error(
        `Snapshot cannot safely export symlink "${linkPath}": target escapes repository`,
      );
    }
    return resolved;
  };

  const validated: ValidatedSymlink[] = [];
  for (const [linkPath, { target }] of byPath.entries()) {
    const visited = new Set<string>([linkPath]);
    let cur = resolveStep(linkPath, target);
    let depth = 0;
    while (byPath.has(cur)) {
      if (visited.has(cur) || ++depth > 16) {
        throw Error(
          `Snapshot cannot safely export symlink "${linkPath}": cyclic or overly deep symlink chain`,
        );
      }
      visited.add(cur);
      cur = resolveStep(cur, byPath.get(cur)!.target);
    }
    validated.push({ linkPath, target, resolvedRel: cur });
  }
  return validated;
}

function materializeSnapshotSymlinks(
  work: string,
  links: ValidatedSymlink[],
  createdLinks: string[],
): void {
  for (const { linkPath, target, resolvedRel } of links) {
    const dest = join(work, linkPath);
    const resolvedAbs = join(work, resolvedRel);
    mkdirSync(dirname(dest), { recursive: true });
    try {
      const st = lstatSync(dest);
      if (st.isSymbolicLink() || st.isFile()) unlinkSync(dest);
    } catch {
      // dest missing
    }
    if (process.platform !== "win32") {
      symlinkSync(target, dest);
      createdLinks.push(dest);
      continue;
    }
    if (existsSync(resolvedAbs)) {
      let isDir = false;
      try {
        isDir = statSync(resolvedAbs).isDirectory();
      } catch {
        isDir = false;
      }
      if (isDir) {
        try {
          symlinkSync(resolvedAbs, dest, "junction");
          createdLinks.push(dest);
        } catch {
          cpSync(resolvedAbs, dest, { recursive: true });
        }
      } else {
        try {
          symlinkSync(target, dest, "file");
          createdLinks.push(dest);
        } catch {
          copyFileSync(resolvedAbs, dest);
        }
      }
    } else {
      try {
        symlinkSync(target, dest, "file");
        createdLinks.push(dest);
      } catch {
        // dangling internal symlink on unprivileged Windows; leave omitted safely
      }
    }
  }
}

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
  const createdLinks: string[] = [];
  let depsState: SnapshotDepsState | undefined;
  let cleaned = false;

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    try {
      process.chdir(cwd);
    } catch {
      // ignore if original cwd disappeared
    }
    cleanupSnapshotLinks(createdLinks);
    removeRemainingSymlinksUnder(dir);
    for (const key of ["PWD", "GIT_INDEX_FILE"])
      if (!(key in saved)) delete process.env[key];
    if (!(pathKey in saved)) delete process.env[pathKey];
    Object.assign(process.env, saved);
    if (hasRemainingSymlink(dir)) {
      throw Error(
        `Refusing recursive cleanup: symlink remains under snapshot dir ${dir}`,
      );
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  };

  const makeSignalHandler = (sig: "SIGINT" | "SIGTERM") => () => {
    killActiveGates();
    try {
      cleanup();
    } finally {
      process.off("SIGINT", onSigInt);
      process.off("SIGTERM", onSigTerm);
      process.exit(sig === "SIGINT" ? 130 : 143);
    }
  };
  const onSigInt = makeSignalHandler("SIGINT");
  const onSigTerm = makeSignalHandler("SIGTERM");
  process.on("SIGINT", onSigInt);
  process.on("SIGTERM", onSigTerm);

  try {
    mkdirSync(work);
    // Pin checkout to the same immutable tree even if another process stages files.
    process.env.GIT_INDEX_FILE = join(dir, "index");
    git("read-tree", tree);
    const entries = git("ls-files", "--stage", "-z");
    if (!entries) throw Error("Empty Git index");
    const internalSymlinks = validateAndParseSnapshotSymlinks(entries, (sha) =>
      git("cat-file", "blob", sha),
    );
    const submodules = detectSubmodules(entries);
    git(
      "checkout-index",
      "--all",
      "--prefix=" + work.replaceAll("\\", "/") + "/",
    );
    if (internalSymlinks.length > 0) {
      materializeSnapshotSymlinks(work, internalSymlinks, createdLinks);
    }
    depsState = prepareSnapshotDeps(
      cwd,
      work,
      entries,
      dirtyOutsideIndex,
      createdLinks,
    );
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
    process.off("SIGINT", onSigInt);
    process.off("SIGTERM", onSigTerm);
    cleanup();
  }
}

export function detectIgnoredRootConfig(): {
  detected: boolean;
  paths: string[];
} {
  let rootEntries: string[];
  try {
    rootEntries = readdirSync(".");
  } catch {
    return { detected: true, paths: [".verdictgate.json"] };
  }
  const candidates = rootEntries.filter((name) =>
    /^\.verdictgate\.json$/i.test(name),
  );
  if (candidates.length === 0) return { detected: false, paths: [] };

  const flagged: string[] = [];
  for (const name of candidates) {
    try {
      const tracked = git("ls-files", "--stage", "-z", "--", name);
      // Tracked configs matching an ignore pattern are not automatically rejected.
      if (tracked) continue;
    } catch {
      flagged.push(name);
      continue;
    }
    const res = spawnSync(
      "git",
      ["-c", "core.quotePath=false", "check-ignore", "-q", "--", name],
      { stdio: "ignore" },
    );
    // Exit 0 = ignored, 1 = not ignored, anything else/error = unprovable.
    if (res.status !== 1) flagged.push(name);
  }
  return { detected: flagged.length > 0, paths: flagged };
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
