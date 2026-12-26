import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  statSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { git } from "./diff-reader";

export const LOCKFILES = [
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
] as const;

const LOCKFILE_SET = new Set<string>(LOCKFILES);

const DEP_MANIFEST_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
  "overrides",
  "resolutions",
  "workspaces",
] as const;

const DECLARED_DEP_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
] as const;

export type SnapshotDepIssue = {
  dir: string;
  code:
    | "LOCKFILE_MISMATCH"
    | "MANIFEST_MISMATCH"
    | "MISSING_NODE_MODULES"
    | "DIRTY_WORKSPACE_LINK";
  message: string;
};

export type SnapshotDepsState = {
  isSnapshot: boolean;
  issuesByDir: Map<string, SnapshotDepIssue>;
  linkedDirs: Set<string>;
  linkedSrcNodeModules: Map<string, string>;
  initialNodeModulesFingerprints: Map<string, string>;
  createdLinks: string[];
  binPaths: string[];
  limits: string[];
};

export function captureNodeModulesFingerprint(nodeModulesDir: string): string {
  const hash = createHash("sha256");
  const hiddenLock = join(nodeModulesDir, ".package-lock.json");
  try {
    if (existsSync(hiddenLock)) {
      hash.update("LOCK:");
      hash.update(readFileSync(hiddenLock));
    } else {
      hash.update("NO_HIDDEN_LOCK");
    }
  } catch {
    hash.update("NO_HIDDEN_LOCK");
  }
  hash.update("\0");
  try {
    const entries = readdirSync(nodeModulesDir).sort();
    hash.update(`COUNT:${entries.length}\0`);
    for (const name of entries) {
      hash.update(name + "\0");
      if (name.startsWith("@")) {
        try {
          const scopeDir = join(nodeModulesDir, name);
          if (statSync(scopeDir).isDirectory()) {
            const subEntries = readdirSync(scopeDir).sort();
            hash.update(`SCOPE:${name}:${subEntries.length}:`);
            for (const sub of subEntries) hash.update(sub + "\0");
          }
        } catch {
          hash.update(`SCOPE:${name}:UNREADABLE\0`);
        }
      }
    }
    const binDir = join(nodeModulesDir, ".bin");
    try {
      if (existsSync(binDir) && statSync(binDir).isDirectory()) {
        const binEntries = readdirSync(binDir).sort();
        hash.update(`BIN:${binEntries.length}:`);
        for (const b of binEntries) hash.update(b + "\0");
      }
    } catch {
      hash.update("BIN:UNREADABLE\0");
    }
  } catch {
    hash.update("UNREADABLE\0");
  }
  return hash.digest("hex");
}

export function detectNodeModulesMutation(
  state: SnapshotDepsState | undefined,
): string[] {
  if (!state || state.linkedSrcNodeModules.size === 0) return [];
  const mutated: string[] = [];
  for (const [relDir, srcNm] of state.linkedSrcNodeModules.entries()) {
    const before = state.initialNodeModulesFingerprints.get(relDir);
    const after = captureNodeModulesFingerprint(srcNm);
    if (before !== after) {
      mutated.push(relDir || ".");
    }
  }
  return mutated.sort();
}

function normRel(p: string): string {
  const clean = p.replaceAll("\\", "/").replace(/\/+$/, "");
  return clean === "." ? "" : clean;
}

export function canonicalFsPath(p: string): string {
  try {
    return typeof realpathSync.native === "function"
      ? realpathSync.native(p)
      : realpathSync(p);
  } catch {
    try {
      return realpathSync(p);
    } catch {
      return resolve(p);
    }
  }
}

function normalizeAbsForCompare(p: string): string {
  let out = p.replace(/^\\\\\?\\|^\/\/\?\//, "").replaceAll("\\", "/");
  if (/^[a-zA-Z]:\/+$/.test(out)) return out.slice(0, 2) + "/";
  if (/^\/+$/.test(out)) return "/";
  return out.replace(/\/+$/, "");
}

export function relativePathIfInside(
  parent: string,
  target: string,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const parentNorm = normalizeAbsForCompare(parent);
  const targetNorm = normalizeAbsForCompare(target);
  const parentCmp = platform === "win32" ? parentNorm.toLowerCase() : parentNorm;
  const targetCmp = platform === "win32" ? targetNorm.toLowerCase() : targetNorm;
  if (targetCmp === parentCmp) return "";
  if (parentCmp.endsWith("/")) {
    return targetCmp.startsWith(parentCmp)
      ? targetNorm.slice(parentNorm.length)
      : null;
  }
  return targetCmp.startsWith(parentCmp + "/")
    ? targetNorm.slice(parentNorm.length + 1)
    : null;
}

function sha256File(path: string): string | null {
  if (!existsSync(path)) return null;
  try {
    return createHash("sha256").update(readFileSync(path)).digest("hex");
  } catch {
    return null;
  }
}

function sortJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJson);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = sortJson((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

function canonicalDepManifest(pkgJsonPath: string): {
  exists: boolean;
  hasDeclaredDeps: boolean;
  hash: string | null;
  raw?: Record<string, unknown>;
} {
  if (!existsSync(pkgJsonPath)) {
    return { exists: false, hasDeclaredDeps: false, hash: null };
  }
  try {
    const raw = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as Record<
      string,
      unknown
    >;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { exists: true, hasDeclaredDeps: false, hash: "invalid" };
    }
    const subset: Record<string, unknown> = {};
    for (const field of DEP_MANIFEST_FIELDS) {
      if (field in raw) subset[field] = sortJson(raw[field]);
    }
    const hasDeclaredDeps = DECLARED_DEP_FIELDS.some((field) => {
      const val = raw[field];
      return (
        val !== null &&
        typeof val === "object" &&
        !Array.isArray(val) &&
        Object.keys(val as Record<string, unknown>).length > 0
      );
    });
    const hash = createHash("sha256")
      .update(JSON.stringify(subset))
      .digest("hex");
    return { exists: true, hasDeclaredDeps, hash, raw };
  } catch {
    return { exists: true, hasDeclaredDeps: false, hash: "invalid" };
  }
}

export function isDirtyPath(
  relPath: string,
  dirtyOutsideIndex: Set<string>,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const clean = normRel(relPath);
  const cleanCmp = platform === "win32" ? clean.toLowerCase() : clean;
  for (const dirty of dirtyOutsideIndex) {
    if (!cleanCmp) return true;
    const dirtyNorm = normRel(dirty);
    const dirtyCmp = platform === "win32" ? dirtyNorm.toLowerCase() : dirtyNorm;
    if (dirtyCmp === cleanCmp || dirtyCmp.startsWith(cleanCmp + "/"))
      return true;
  }
  return false;
}

export function collectDirtyOutsideIndex(): Set<string> {
  const dirty = new Set<string>();
  const unstaged = git("diff", "--name-only", "-z");
  for (const file of unstaged.split("\0")) {
    if (file) dirty.add(normRel(file));
  }
  const untracked = git("ls-files", "--others", "--exclude-standard", "-z");
  for (const file of untracked.split("\0")) {
    if (file) dirty.add(normRel(file));
  }
  return dirty;
}

function findDirtyWorkspaceLink(
  srcNodeModules: string,
  srcPkgDir: string,
  repoRootReal: string,
  dirtyOutsideIndex: Set<string>,
  snapPkgRaw?: Record<string, unknown>,
): string | null {
  if (dirtyOutsideIndex.size === 0) return null;

  const nmReal = canonicalFsPath(srcNodeModules);

  const checkEntry = (entryPath: string): string | null => {
    let st;
    try {
      st = lstatSync(entryPath);
    } catch {
      return null;
    }
    if (!st.isSymbolicLink()) return null;
    const target = canonicalFsPath(entryPath);
    const pkgRel = relativePathIfInside(repoRootReal, target);
    const insideNm = relativePathIfInside(nmReal, target) !== null;
    if (pkgRel && !insideNm && isDirtyPath(pkgRel, dirtyOutsideIndex)) {
      return pkgRel;
    }
    return null;
  };

  try {
    for (const entry of readdirSync(srcNodeModules, { withFileTypes: true })) {
      if (entry.name === ".bin") continue;
      const full = join(srcNodeModules, entry.name);
      if (entry.name.startsWith("@")) {
        const directHit = checkEntry(full);
        if (directHit) return directHit;
        let scopedDir;
        try {
          scopedDir = statSync(full).isDirectory();
        } catch {
          scopedDir = false;
        }
        if (scopedDir) {
          for (const sub of readdirSync(full)) {
            const hit = checkEntry(join(full, sub));
            if (hit) return hit;
          }
          continue;
        }
      }
      const hit = checkEntry(full);
      if (hit) return hit;
    }
  } catch {
    // unreadable node_modules entry; ignore here
  }

  if (snapPkgRaw) {
    for (const field of DECLARED_DEP_FIELDS) {
      const deps = snapPkgRaw[field];
      if (!deps || typeof deps !== "object" || Array.isArray(deps)) continue;
      for (const spec of Object.values(deps as Record<string, unknown>)) {
        if (typeof spec !== "string" || !spec.startsWith("file:")) continue;
        const target = canonicalFsPath(
          resolve(srcPkgDir, spec.slice("file:".length)),
        );
        const pkgRel = relativePathIfInside(repoRootReal, target);
        if (pkgRel && isDirtyPath(pkgRel, dirtyOutsideIndex)) return pkgRel;
      }
    }
  }

  return null;
}

export function prepareSnapshotDeps(
  repoRoot: string,
  work: string,
  entries: string,
  dirtyOutsideIndex: Set<string>,
  createdLinks: string[] = [],
  linkFn: typeof symlinkSync = symlinkSync,
): SnapshotDepsState {
  const repoRootReal = canonicalFsPath(repoRoot);
  const state: SnapshotDepsState = {
    isSnapshot: true,
    issuesByDir: new Map(),
    linkedDirs: new Set(),
    linkedSrcNodeModules: new Map(),
    initialNodeModulesFingerprints: new Map(),
    createdLinks,
    binPaths: [],
    limits: [],
  };

  const pkgDirsSet = new Set<string>();
  for (const rec of entries.split("\0")) {
    const tab = rec.indexOf("\t");
    if (tab <= 0) continue;
    const file = rec.slice(tab + 1).replaceAll("\\", "/");
    if (/(?:^|\/)node_modules\//.test(file)) continue;
    const base = posix.basename(file);
    if (base === "package.json" || LOCKFILE_SET.has(base)) {
      const dir = normRel(posix.dirname(file));
      pkgDirsSet.add(dir);
    }
  }

  const pkgDirs = [...pkgDirsSet].sort((a, b) => {
    const depthA = a ? a.split("/").length : 0;
    const depthB = b ? b.split("/").length : 0;
    return depthA - depthB || a.localeCompare(b);
  });

  const hasLinkedAncestor = (relDir: string): boolean => {
    let cur = relDir;
    while (true) {
      if (state.linkedDirs.has(cur)) return true;
      if (!cur) return false;
      const parent = normRel(dirname(cur));
      if (parent === cur) return false;
      cur = parent;
    }
  };

  for (const relDir of pkgDirs) {
    const srcDir = relDir ? join(repoRootReal, relDir) : repoRootReal;
    const snapDir = relDir ? join(work, relDir) : work;
    const label = relDir || ".";

    const snapLocks: string[] = [];
    let lockMismatch: string | null = null;
    for (const lf of LOCKFILES) {
      const snapHash = sha256File(join(snapDir, lf));
      if (!snapHash) continue;
      snapLocks.push(lf);
      const srcHash = sha256File(join(srcDir, lf));
      if (!srcHash || srcHash !== snapHash) {
        lockMismatch = lf;
        break;
      }
    }

    if (lockMismatch) {
      state.issuesByDir.set(relDir, {
        dir: relDir,
        code: "LOCKFILE_MISMATCH",
        message: `Lockfile ${lockMismatch} mismatch (${label}); sync local deps (no auto install)`,
      });
      continue;
    }

    const snapPkg = canonicalDepManifest(join(snapDir, "package.json"));
    const srcPkg = canonicalDepManifest(join(srcDir, "package.json"));
    if (snapPkg.exists && (!srcPkg.exists || snapPkg.hash !== srcPkg.hash)) {
      state.issuesByDir.set(relDir, {
        dir: relDir,
        code: "MANIFEST_MISMATCH",
        message: `package.json deps mismatch (${label}); sync local deps (no auto install)`,
      });
      continue;
    }

    const srcNodeModules = join(srcDir, "node_modules");
    const snapNodeModules = join(snapDir, "node_modules");
    let hasSrcNodeModules = false;
    try {
      hasSrcNodeModules =
        existsSync(srcNodeModules) && statSync(srcNodeModules).isDirectory();
    } catch {
      hasSrcNodeModules = false;
    }

    if (hasSrcNodeModules) {
      const dirtyPkg = findDirtyWorkspaceLink(
        srcNodeModules,
        srcDir,
        repoRootReal,
        dirtyOutsideIndex,
        snapPkg.raw,
      );
      if (dirtyPkg) {
        state.issuesByDir.set(relDir, {
          dir: relDir,
          code: "DIRTY_WORKSPACE_LINK",
          message: `Dirty workspace link "${dirtyPkg}" outside index; stage or stash it first`,
        });
        continue;
      }
      if (!existsSync(snapNodeModules)) {
        const preFp = captureNodeModulesFingerprint(srcNodeModules);
        linkFn(
          srcNodeModules,
          snapNodeModules,
          process.platform === "win32" ? "junction" : "dir",
        );
        state.createdLinks.push(snapNodeModules);
        state.linkedSrcNodeModules.set(relDir, srcNodeModules);
        state.initialNodeModulesFingerprints.set(relDir, preFp);
      }
      state.linkedDirs.add(relDir);
      const binDir = join(snapNodeModules, ".bin");
      if (existsSync(binDir)) state.binPaths.push(binDir);
    } else if (snapPkg.hasDeclaredDeps || snapLocks.length > 0) {
      if (!hasLinkedAncestor(relDir)) {
        state.issuesByDir.set(relDir, {
          dir: relDir,
          code: "MISSING_NODE_MODULES",
          message: `node_modules missing (${label}); run npm ci locally (no auto install)`,
        });
      }
    }
  }

  if (state.linkedDirs.size > 0) {
    state.limits.push("node_modules linked read-write");
  }

  return state;
}

function unlinkSingleSymlink(linkPath: string): void {
  let st;
  try {
    st = lstatSync(linkPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
    return;
  }
  if (!st.isSymbolicLink()) return;
  try {
    unlinkSync(linkPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return;
    if (
      process.platform === "win32" &&
      (code === "EPERM" || code === "EISDIR")
    ) {
      try {
        rmdirSync(linkPath);
      } catch {
        // best-effort junction unlink; checked by hasRemainingSymlink
      }
    }
  }
}

export function cleanupSnapshotLinks(createdLinks: string[]): void {
  for (let i = createdLinks.length - 1; i >= 0; i--) {
    unlinkSingleSymlink(createdLinks[i]);
  }
}

export function removeRemainingSymlinksUnder(dir: string): void {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    let st;
    try {
      st = lstatSync(full);
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) {
      unlinkSingleSymlink(full);
    } else if (st.isDirectory()) {
      removeRemainingSymlinksUnder(full);
    }
  }
}

export function hasRemainingSymlink(dir: string): boolean {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    let st;
    try {
      st = lstatSync(full);
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) return true;
    if (st.isDirectory() && hasRemainingSymlink(full)) return true;
  }
  return false;
}

export function findSnapshotDepIssueForDirs(
  state: SnapshotDepsState | undefined,
  gateCwds: string[],
): SnapshotDepIssue | undefined {
  if (!state || state.issuesByDir.size === 0) return undefined;
  for (const rawCwd of gateCwds) {
    let cur = normRel(rawCwd);
    while (true) {
      const hit = state.issuesByDir.get(cur);
      if (hit) return hit;
      if (!cur) break;
      const parent = normRel(dirname(cur));
      if (parent === cur) break;
      cur = parent;
    }
  }
  return undefined;
}
