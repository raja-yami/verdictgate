import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { parse } from "./hunk-parser";
import { markers } from "../adapters/marker-injector";
import { lexer } from "../scanner/prefilter";
import { source, protectedPath, configuration } from "../scanner/registry";
import {
  excludedSource,
  noopChanges,
  verdictConfigWeakened,
} from "../scanner/rules/anti-tamper";
import { openSync, readSync, closeSync } from "node:fs";
import type { Line } from "../types";
import type { FileContext } from "../scanner";

export type AddedFileMeta = {
  file: string;
  size?: number;
  isArchive: boolean;
  isBinary: boolean;
};

const ARCHIVE_RE = /\.(?:zip|tar|tgz|gz|bz2|xz|7z|rar)$/i;

export function git(...args: string[]) {
  return execFileSync("git", ["-c", "core.quotePath=false", ...args], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}
const max = 1024 * 1024;
function fileMeta(path: string, rev: string | null): { size?: number; isBinary: boolean } {
  try {
    if (rev === null) {
      const stat = lstatSync(path);
      if (!stat.isFile()) return { isBinary: false };
      const buf = Buffer.alloc(Math.min(8192, stat.size));
      if (buf.length > 0) {
        const fd = openSync(path, "r");
        try {
          readSync(fd, buf, 0, buf.length, 0);
        } finally {
          closeSync(fd);
        }
      }
      return { size: stat.size, isBinary: buf.includes(0) };
    }
    const spec = rev + ":" + path;
    const size = Number(git("cat-file", "-s", spec));
    if (size === 0) return { size, isBinary: false };
    const head = execFileSync("git", ["-c", "core.quotePath=false", "cat-file", "blob", spec], {
      maxBuffer: Math.min(Math.max(size + 64, 8192), 32 * 1024 * 1024),
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { size, isBinary: head.subarray(0, 8192).includes(0) };
  } catch {
    return { isBinary: false };
  }
}
function read(path: string, rev: string | null) {
  if (rev === null) {
    const stat = lstatSync(path);
    if (!stat.isFile()) return undefined;
    if (stat.size > max) return undefined;
    return readFileSync(path, "utf8");
  }
  const spec = rev + ":" + path;
  return Number(git("cat-file", "-s", spec)) > max
    ? undefined
    : git("cat-file", "blob", spec);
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
export function changes(
  snippet: string,
  range?: import("./scope").Scope,
) {
  const revisions = (stage: boolean) =>
    range?.start
      ? [range.start, range.headSha!]
      : range?.treeSha && range.headSha
        ? [range.headSha, range.treeSha]
        : stage
          ? ["--cached"]
          : [];
  const hash = createHash("sha256");
  const sets: Line[][] = [],
    skipped: string[] = [];
  const changedFilesSet = new Set<string>();
  const fileContexts = new Map<string, FileContext>();
  const addedFileMetaMap = new Map<string, AddedFileMeta>();
  let changed = false,
    total = 0;
  function inspect(
    old: string,
    file: string,
    kind: string,
    stage: boolean,
    untracked = false,
  ) {
    changedFilesSet.add(file);
    if (old && old !== file) changedFilesSet.add(old);
    const afterRev = range?.start
      ? range.headSha!
      : (range?.treeSha ?? (stage ? "" : null));
    if (kind === "A") {
      const isArchive = ARCHIVE_RE.test(file);
      if (isArchive) {
        addedFileMetaMap.set(file, { file, isArchive: true, isBinary: true });
      } else if (!source.test(file)) {
        const meta = fileMeta(file, afterRev);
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
    const docs = /^(AGENTS|CLAUDE)\.md$/;
    if (
      ![old, file].some(
        (p) =>
          source.test(p) ||
          configuration.test(p) ||
          protectedPath.test(p) ||
          docs.test(p),
      )
    )
      return;
    changed ||= source.test(old) || source.test(file);
    const before =
      kind === "A"
        ? ""
        : read(old, range?.start ?? (stage ? (range?.headSha ?? "HEAD") : ""));
    const after =
      kind === "D"
        ? ""
        : read(
            file,
            range?.start
              ? range.headSha!
              : (range?.treeSha ?? (stage ? "" : null)),
          );
    hash.update(JSON.stringify([stage, old, file, kind, before, after]));
    const synthetic = (path: string, added: boolean): Line => ({
      file: path,
      added,
      text: "",
      line: 1,
    });
    if (old !== file && protectedPath.test(old))
      sets.push([synthetic(old, false)]);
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
      if (protectedPath.test(file)) sets.push([synthetic(file, true)]);
      return;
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
        sets.push([line]);
      }
      if (docs.test(file) && !source.test(old)) return;
    }
    if (before === after && old !== file) {
      if (protectedPath.test(file)) sets.push([synthetic(file, true)]);
      return;
    }
    const rows: Line[] = untracked
      ? after
          .split(/\r?\n/)
          .map((text, i) => ({ file, text, line: i + 1, added: true }))
      : parse(
          git(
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
            "--",
            ...new Set([old, file]),
          ),
        );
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
    if (file === ".verdictgate.json") {
      const weakKeys = verdictConfigWeakened(before, after);
      for (const key of weakKeys) markWeak(key);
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
      const prev = fileContexts.get(file);
      fileContexts.set(file, { before: prev ? prev.before : before, after });
    }
    sets.push(rows);
  }
  const scoped = range?.start || range?.treeSha;
  for (const stage of scoped ? [true] : [true, false]) {
    const paths = git(
      "diff",
      ...revisions(stage),
      "-M",
      "--name-status",
      "-z",
    ).split("\0");
    for (let i = 0; paths[i];) {
      const kind = paths[i++][0],
        old = paths[i++],
        file = kind === "R" ? paths[i++] : old;
      if (kind === "U") throw Error("Unresolved merge: " + file);
      inspect(old, file, kind, stage);
    }
  }
  if (!scoped)
    for (const file of git(
      "ls-files",
      "--others",
      "--exclude-standard",
      "-z",
    ).split("\0"))
      if (file) inspect(file, file, "A", false, true);
  return {
    sets,
    skipped,
    changed,
    changedFiles: [...changedFilesSet].sort(),
    fileContexts,
    addedFileMeta: [...addedFileMetaMap.values()].sort((a, b) =>
      a.file.localeCompare(b.file),
    ),
    diffSha256: hash.digest("hex"),
  };
}
