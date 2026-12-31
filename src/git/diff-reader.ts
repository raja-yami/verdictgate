import { createHash } from "node:crypto";
import { spawnSync, execFileSync } from "node:child_process";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { parse } from "./hunk-parser";
import { batchReadObjects } from "./batch";
import { markers } from "../adapters/marker-injector";
import { lexer } from "../scanner/prefilter";
import { source, protectedPath, configuration } from "../scanner/registry";
import {
  excludedSource,
  isBootstrapVerdictConfig,
  noopChanges,
  verdictConfigWeakened,
} from "../scanner/rules/anti-tamper";
import type { DiffBatch, DiffStage, Line } from "../types";
import type { FileContext } from "../scanner";

export type AddedFileMeta = {
  file: string;
  size?: number;
  isArchive: boolean;
  isBinary: boolean;
};

const ARCHIVE_RE = /\.(?:zip|tar|tgz|gz|bz2|xz|7z|rar)$/i;
const EXACT_CONFIG_NAME = ".verdictgate.json";
const VERDICT_CONFIG_RE = /^\.verdictgate\.json$/i;
const max = 1024 * 1024;

type TreeEntry = { mode: string; path: string; stage?: string };

function listRootTreeEntries(rev: string): { ok: boolean; entries: TreeEntry[] } {
  try {
    const raw = git("ls-tree", "-z", rev);
    const entries: TreeEntry[] = [];
    for (const rec of raw.split("\0")) {
      if (!rec) continue;
      const tab = rec.indexOf("\t");
      if (tab <= 0) continue;
      const mode = rec.slice(0, tab).split(/\s+/)[0];
      const path = rec.slice(tab + 1);
      entries.push({ mode, path });
    }
    return { ok: true, entries };
  } catch {
    return { ok: false, entries: [] };
  }
}

function listRootIndexEntries(): { ok: boolean; entries: TreeEntry[] } {
  try {
    const raw = git("ls-files", "--stage", "-z");
    const entries: TreeEntry[] = [];
    for (const rec of raw.split("\0")) {
      if (!rec) continue;
      const tab = rec.indexOf("\t");
      if (tab <= 0) continue;
      const parts = rec.slice(0, tab).split(/\s+/);
      const mode = parts[0];
      const stage = parts[2];
      const path = rec.slice(tab + 1);
      if (path.includes("/") || path.includes("\\")) continue;
      entries.push({ mode, stage, path });
    }
    return { ok: true, entries };
  } catch {
    return { ok: false, entries: [] };
  }
}

function hasHeadCommit(): boolean {
  const res = spawnSync(
    "git",
    ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
    { stdio: "ignore" },
  );
  return res.status === 0;
}

function isRegularNonExecutableWorktreeFile(path: string): boolean {
  try {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink() || !stat.isFile()) return false;
    if (process.platform !== "win32" && (stat.mode & 0o111) !== 0) return false;
    return true;
  } catch {
    return false;
  }
}

function checkWorktreeRootConfigAliases(): { ok: boolean; aliases: string[] } {
  try {
    const aliases = readdirSync(".").filter((name) =>
      VERDICT_CONFIG_RE.test(name),
    );
    return { ok: true, aliases };
  } catch {
    return { ok: false, aliases: [] };
  }
}

export function git(...args: string[]) {
  return execFileSync("git", ["-c", "core.quotePath=false", ...args], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function readWorktree(path: string): {
  exists: boolean;
  size: number;
  text?: string;
  isBinary: boolean;
} {
  try {
    const stat = lstatSync(path);
    if (!stat.isFile())
      return { exists: true, size: stat.size, isBinary: false };
    const buf = readFileSync(path);
    const isBinary = buf.subarray(0, 8192).includes(0);
    if (stat.size > max || isBinary) {
      return { exists: true, size: stat.size, isBinary };
    }
    return {
      exists: true,
      size: stat.size,
      text: buf.toString("utf8"),
      isBinary: false,
    };
  } catch {
    return { exists: false, size: 0, isBinary: false };
  }
}

function managedBlock(s: string) {
  try {
    return { valid: true, block: markers(s).block.replaceAll("\r\n", "\n") };
  } catch (error) {
    return { valid: false, block: String(error) };
  }
}

function annotate(rows: Line[], body: string, file: string, added: boolean) {
  const unchanged: Line[] = [];
  if (!source.test(file)) return unchanged;
  const filter = lexer(/\.pyi?$/.test(file));
  const targets = new Map(
    rows.filter((r) => r.added === added).map((r) => [r.line, r]),
  );
  let i = 0;
  for (const text of body.split(/\r?\n/)) {
    const filtered = filter(text);
    const row = targets.get(++i);
    if (row) Object.assign(row, filtered);
    else unchanged.push({ file, line: i, text, added, ...filtered });
  }
  return unchanged;
}

type ChangeItem = {
  old: string;
  file: string;
  kind: string;
  stage: boolean;
  untracked: boolean;
  beforeRev: string;
  afterRev: string | null;
  relevant: boolean;
};

export function changes(snippet: string, range?: import("./scope").Scope) {
  const revisions = (stage: boolean) =>
    range?.start
      ? [range.start, range.headSha!]
      : range?.treeSha && range.headSha
        ? [range.headSha, range.treeSha]
        : stage
          ? ["--cached"]
          : [];
  const docs = /^(AGENTS|CLAUDE)\.md$/;
  const scoped = range?.start || range?.treeSha;
  const items: ChangeItem[] = [];
  const changedFilesSet = new Set<string>();
  const batchSpecs: string[] = [];

  for (const stage of scoped ? [true] : [true, false]) {
    const paths = git(
      "diff",
      ...revisions(stage),
      "-M",
      "--name-status",
      "-z",
    ).split("\0");
    const beforeRev = range?.start ?? (stage ? (range?.headSha ?? "HEAD") : "");
    const afterRev = range?.start
      ? range.headSha!
      : (range?.treeSha ?? (stage ? "" : null));
    for (let i = 0; paths[i];) {
      const kind = paths[i++][0],
        old = paths[i++],
        file = kind === "R" ? paths[i++] : old;
      if (kind === "U") throw Error("Unresolved merge: " + file);
      changedFilesSet.add(file);
      if (old && old !== file) changedFilesSet.add(old);
      const relevant = [old, file].some(
        (p) =>
          source.test(p) ||
          configuration.test(p) ||
          protectedPath.test(p) ||
          docs.test(p),
      );
      items.push({
        old,
        file,
        kind,
        stage,
        untracked: false,
        beforeRev,
        afterRev,
        relevant,
      });
      if (relevant && kind !== "A") batchSpecs.push(beforeRev + ":" + old);
      if (
        afterRev !== null &&
        kind !== "D" &&
        (relevant ||
          (kind === "A" && !ARCHIVE_RE.test(file) && !source.test(file)))
      ) {
        batchSpecs.push(afterRev + ":" + file);
      }
    }
  }
  if (!scoped) {
    for (const file of git(
      "ls-files",
      "--others",
      "--exclude-standard",
      "-z",
    ).split("\0")) {
      if (!file) continue;
      changedFilesSet.add(file);
      const relevant =
        source.test(file) ||
        configuration.test(file) ||
        protectedPath.test(file) ||
        docs.test(file);
      items.push({
        old: file,
        file,
        kind: "A",
        stage: false,
        untracked: true,
        beforeRev: "",
        afterRev: null,
        relevant,
      });
    }
  }

  const configItems = items.filter(
    ({ old, file }) => VERDICT_CONFIG_RE.test(old) || VERDICT_CONFIG_RE.test(file),
  );
  const exactConfigItems =
    configItems.length > 0 &&
    configItems[0].kind === "A" &&
    configItems.every(
      ({ kind, old, file }) =>
        old === EXACT_CONFIG_NAME &&
        file === EXACT_CONFIG_NAME &&
        (kind === "A" || kind === "M"),
    );

  // Check identity & provenance for .verdictgate.json across ref trees, index, and worktree.
  let provenanceValid = exactConfigItems;
  if (provenanceValid) {
    // 1. Reference tree(s) must contain ZERO case-insensitive aliases.
    const refRevs: string[] = [];
    if (range?.baseSha) {
      refRevs.push(range.baseSha);
      if (range.start && range.start !== range.baseSha)
        refRevs.push(range.start);
    } else if (range?.headSha) {
      refRevs.push(range.headSha);
    } else if (hasHeadCommit()) {
      refRevs.push("HEAD");
    }
    for (const refRev of refRevs) {
      const refTree = listRootTreeEntries(refRev);
      if (
        !refTree.ok ||
        refTree.entries.some((e) => VERDICT_CONFIG_RE.test(e.path))
      ) {
        provenanceValid = false;
        break;
      }
    }
  }
  if (provenanceValid) {
    // 2. Target tree (HEAD for --base, treeSha for --staged, index for local)
    //    must have at most one case-insensitive alias, strictly named .verdictgate.json
    //    with Git mode 100644 (reject 100755, 120000 symlink, 160000 submodule, conflicts).
    const targetRes = range?.baseSha
      ? listRootTreeEntries(range.headSha!)
      : range?.treeSha
        ? listRootTreeEntries(range.treeSha)
        : listRootIndexEntries();
    if (!targetRes.ok) {
      provenanceValid = false;
    } else {
      const aliases = targetRes.entries.filter((e) =>
        VERDICT_CONFIG_RE.test(e.path),
      );
      if (aliases.length > 1) {
        provenanceValid = false;
      } else if (aliases.length === 1) {
        const entry = aliases[0];
        if (
          entry.path !== EXACT_CONFIG_NAME ||
          entry.mode !== "100644" ||
          (entry.stage !== undefined && entry.stage !== "0")
        ) {
          provenanceValid = false;
        }
      }
    }
  }
  if (provenanceValid && !scoped) {
    // 3. For local worktree scope only (--staged never reads worktree policy):
    //    check root aliases and ensure regular non-executable file.
    const wt = checkWorktreeRootConfigAliases();
    if (!wt.ok || wt.aliases.length > 1) {
      provenanceValid = false;
    } else if (wt.aliases.length === 1) {
      if (
        wt.aliases[0] !== EXACT_CONFIG_NAME ||
        !isRegularNonExecutableWorktreeFile(EXACT_CONFIG_NAME)
      ) {
        provenanceValid = false;
      }
    }
  }

  // Batch fetch all needed Git objects in at most two git cat-file processes.
  const objects = batchReadObjects(batchSpecs, max);
  const bootstrapCandidateBatches: DiffBatch[] = [];
  const configWeaknesses: (() => void)[] = [];

  // Batch parse unified diffs once per stage instead of spawning git diff per file.
  const stageDiffs = new Map<boolean, Map<string, Line[]>>();
  for (const stage of scoped ? [true] : [true, false]) {
    if (!items.some((it) => it.stage === stage && !it.untracked && it.relevant))
      continue;
    const rawDiff = git(
      "--literal-pathspecs",
      "diff",
      ...revisions(stage),
      "-M",
      "-U0",
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      "--src-prefix=a/",
      "--dst-prefix=b/",
    );
    const parsed = parse(rawDiff);
    const byFile = new Map<string, Line[]>();
    for (const row of parsed) {
      let arr = byFile.get(row.file);
      if (!arr) {
        arr = [];
        byFile.set(row.file, arr);
      }
      arr.push(row);
    }
    // Also index removed lines under any rename target file so both old & new stay grouped.
    stageDiffs.set(stage, byFile);
  }

  const hash = createHash("sha256");
  const batches: DiffBatch[] = [];
  const skipped: string[] = [];
  const contextsByStage = new Map<DiffStage, Map<string, FileContext>>([
    ["staged", new Map()],
    ["unstaged", new Map()],
  ]);
  const fileContexts = new Map<string, FileContext>();
  const addedFileMetaMap = new Map<string, AddedFileMeta>();
  let changed = false;
  let total = 0;

  const pushBatch = (rows: Line[], stageName: DiffStage): DiffBatch => {
    for (const row of rows) row.stage = stageName;
    const batch: DiffBatch = {
      rows,
      stage: stageName,
      isBootstrapConfig: false,
    };
    batches.push(batch);
    return batch;
  };

  const readObj = (
    path: string,
    rev: string | null,
  ): { text?: string; size?: number; isBinary: boolean } => {
    if (rev === null) {
      const wt = readWorktree(path);
      return {
        text: wt.text,
        size: wt.exists ? wt.size : undefined,
        isBinary: wt.isBinary,
      };
    }
    const obj = objects.get(rev + ":" + path);
    if (!obj || !obj.exists || obj.type !== "blob")
      return { text: undefined, isBinary: false };
    if (!obj.data || obj.size > max) {
      const sample = spawnSync("git", ["cat-file", "blob", rev + ":" + path], {
        maxBuffer: 8192,
      }).stdout;
      if (!sample || sample.length < Math.min(8192, obj.size))
        throw Error("Cannot sample Git blob " + path);
      return {
        text: undefined,
        size: obj.size,
        isBinary: sample.subarray(0, 8192).includes(0),
      };
    }
    const isBinary = obj.data.subarray(0, 8192).includes(0);
    return {
      text: isBinary ? undefined : obj.data.toString("utf8"),
      size: obj.size,
      isBinary,
    };
  };

  for (const it of items) {
    const { old, file, kind, stage, untracked, beforeRev, afterRev, relevant } =
      it;
    if (kind === "A") {
      if (ARCHIVE_RE.test(file)) {
        addedFileMetaMap.set(file, { file, isArchive: true, isBinary: true });
      } else if (!source.test(file)) {
        const meta = readObj(file, afterRev);
        if (meta.isBinary) {
          addedFileMetaMap.set(file, {
            file,
            size: meta.size,
            isArchive: false,
            isBinary: true,
          });
        }
      }
    }
    if (!relevant) continue;
    changed ||= source.test(old) || source.test(file);
    const stageName: DiffStage = stage ? "staged" : "unstaged";

    const beforeRes =
      kind === "A" ? { text: "", isBinary: false } : readObj(old, beforeRev);
    const afterRes =
      kind === "D" ? { text: "", isBinary: false } : readObj(file, afterRev);
    const before = beforeRes.text;
    const after = afterRes.text;

    hash.update(JSON.stringify([stage, old, file, kind, before, after]));
    const synthetic = (path: string, added: boolean): Line => ({
      file: path,
      added,
      text: "",
      line: 1,
      stage: stageName,
    });
    if (old !== file && protectedPath.test(old))
      pushBatch([synthetic(old, false)], stageName);
    if (
      before === undefined ||
      after === undefined ||
      before.includes("\0") ||
      after.includes("\0") ||
      (total += before.length + after.length) > 16 * max ||
      before.split("\n", 100001).length > 100000 ||
      after.split("\n", 100001).length > 100000
    ) {
      skipped.push(file);
      if (protectedPath.test(file))
        pushBatch([synthetic(file, true)], stageName);
      continue;
    }
    if (docs.test(old) || docs.test(file)) {
      const prior = managedBlock(docs.test(old) ? before : ""),
        next = managedBlock(docs.test(file) ? after : "");
      const a = prior.block,
        b = next.block;
      if (
        !next.valid ||
        !prior.valid ||
        ((a !== b || (old !== file && a)) &&
          !(a === "" && b === snippet.trim()))
      ) {
        const line = synthetic(docs.test(file) ? file : old, !!b);
        line.managed = true;
        line.line = (b ? after : before)
          .split("<!-- verdictgate:start -->")[0]
          .split("\n").length;
        pushBatch([line], stageName);
      }
      if (docs.test(file) && !source.test(old)) continue;
    }
    if (before === after && old !== file) {
      if (protectedPath.test(file))
        pushBatch([synthetic(file, true)], stageName);
      continue;
    }

    let rows: Line[];
    if (untracked) {
      rows = after
        .split(/\r?\n/)
        .map((text, i) => ({ file, text, line: i + 1, added: true }));
    } else {
      const byFile = stageDiffs.get(stage);
      const aRows = byFile?.get(file) ?? [];
      const bRows = old !== file ? (byFile?.get(old) ?? []) : [];
      rows = [...bRows, ...aRows].map((r) => ({ ...r }));
    }
    if (kind === "R" && !protectedPath.test(old))
      for (const row of rows) if (!row.added) row.file = file;
    if (!rows.length && protectedPath.test(file))
      rows.push(synthetic(file, true));

    // Align the unchanged lines left after removing both sides of the diff.
    // Editing a delimiter can turn an unchanged example into executable code.
    const previous = annotate(rows, before, old, false);
    const current = annotate(rows, after, file, true);
    for (let i = 0; i < Math.min(previous.length, current.length); i++) {
      const a = previous[i],
        b = current[i];
      if (a.text === b.text && a.code !== b.code) {
        if (a.code?.trim()) rows.push(a);
        if (b.code?.trim()) rows.push(b);
      }
    }
    const declaration =
      /\b(?:test|it)(?:\.(?:skip|only|todo|fixme))?\s*\(|\bdef\s+test_\w+\s*\(/;
    if (
      source.test(old) &&
      !current.some((r) => declaration.test(r.code ?? "")) &&
      !rows.some((r) => r.added && declaration.test(r.code ?? ""))
    ) {
      const removed = rows.find(
        (r) => !r.added && declaration.test(r.code ?? ""),
      );
      if (removed) removed.removedCase = true;
    }
    const markWeak = (key: string) => {
      const row =
        rows.find((r) => r.added && r.text.includes(key)) ??
        rows.find((r) => r.added) ??
        rows[0];
      if (row) row.weakened = true;
    };
    const batch = pushBatch(rows, stageName);
    if (VERDICT_CONFIG_RE.test(file)) {
      const weakKeys = verdictConfigWeakened(before, after);
      configWeaknesses.push(() => {
        for (const key of weakKeys) markWeak(key);
      });
      if (
        provenanceValid &&
        file === EXACT_CONFIG_NAME &&
        old === EXACT_CONFIG_NAME &&
        isBootstrapVerdictConfig(after)
      ) {
        bootstrapCandidateBatches.push(batch);
      }
    }
    if (/(?:^|\/)tsconfig[^/]*\.json$/i.test(file)) {
      if (before.replace(/\s/g, "") === after.replace(/\s/g, ""))
        for (const r of rows) r.weakened = false;
      else if (excludedSource(before, after)) markWeak("exclude");
    }
    if (/(?:^|\/)package\.json$/.test(file)) {
      const keys = noopChanges(before, after);
      for (const row of rows) row.weakened = false;
      for (const key of keys) markWeak('"' + key + '"');
    }
    if (source.test(file)) {
      const stageContexts = contextsByStage.get(stageName)!;
      const prevStage = stageContexts.get(file);
      stageContexts.set(file, {
        before: prevStage ? prevStage.before : before,
        after,
      });
      const prev = fileContexts.get(file);
      fileContexts.set(file, { before: prev ? prev.before : before, after });
    }
  }

  // Require every visible version to qualify, including staged and unstaged edits.
  if (
    provenanceValid &&
    configItems.length > 0 &&
    bootstrapCandidateBatches.length === configItems.length
  ) {
    for (const batch of bootstrapCandidateBatches)
      batch.isBootstrapConfig = true;
  } else {
    for (const markWeakness of configWeaknesses) markWeakness();
  }

  const sets = batches.map((b) => b.rows);
  return {
    batches,
    sets,
    skipped,
    changed,
    changedFiles: [...changedFilesSet].sort(),
    contextsByStage,
    fileContexts,
    addedFileMeta: [...addedFileMetaMap.values()].sort((a, b) =>
      a.file.localeCompare(b.file),
    ),
    diffSha256: hash.digest("hex"),
  };
}
