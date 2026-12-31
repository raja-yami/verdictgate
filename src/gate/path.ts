import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { isSafeRelativePath } from "../config";

const DEFAULT_MAX_REPORT_BYTES = 16 * 1024 * 1024;

function lstatOptional(p: string): {
  stat: ReturnType<typeof lstatSync> | undefined;
  enotdir: boolean;
} {
  try {
    return { stat: lstatSync(p), enotdir: false };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") return { stat: undefined, enotdir: false };
    if (code === "ENOTDIR") return { stat: undefined, enotdir: true };
    throw error;
  }
}

function resolveContained(root: string, cwd: string, name: string) {
  if (!isSafeRelativePath(name)) throw Error("Unsafe relative path");
  const target = resolve(cwd, name);
  const initial = lstatOptional(target);
  const stat = initial.stat;
  let sawEnotdir = initial.enotdir;
  let parent = target;
  let ancestor = stat;
  while (!ancestor) {
    const next = dirname(parent);
    if (next === parent) throw Error("Missing repository root");
    parent = next;
    const res = lstatOptional(parent);
    ancestor = res.stat;
    sawEnotdir ||= res.enotdir;
  }
  let realParent: string;
  try {
    realParent = realpathSync(parent);
  } catch {
    throw Error("Parent path must be a directory: " + name);
  }
  const diff = relative(realpathSync(root), realParent);
  if (isAbsolute(diff) || diff === ".." || /^\.\.[\\/]/.test(diff))
    throw Error("Path escapes repository root: " + name);
  if (sawEnotdir || (parent !== target && !statSync(parent).isDirectory()))
    throw Error("Parent path must be a directory: " + name);
  return { target, stat };
}

export function contained(root: string, cwd: string, name: string) {
  return resolveContained(root, cwd, name).target;
}

export function readReportBytes(
  root: string,
  cwd: string,
  name: string,
  maxBytes = DEFAULT_MAX_REPORT_BYTES,
) {
  const { target, stat: lst } = resolveContained(root, cwd, name);
  if (!lst) return undefined;
  if (lst.isSymbolicLink() || !lst.isFile()) {
    throw Error("Report path must be a regular file: " + name);
  }
  const realRoot = realpathSync(root);
  const realTarget = realpathSync(target);
  const diff = relative(realRoot, realTarget);
  if (isAbsolute(diff) || diff === ".." || /^\.\.[\\/]/.test(diff)) {
    throw Error("Report path escapes repository root: " + name);
  }
  const noFollow =
    typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
  const fd = openSync(target, constants.O_RDONLY | noFollow | (constants.O_NONBLOCK ?? 0));
  try {
    const fst = fstatSync(fd);
    if (!fst.isFile() || fst.dev !== lst.dev || fst.ino !== lst.ino) {
      throw Error("Report file changed during open: " + name);
    }
    if (fst.size > maxBytes) {
      throw Error(
        `Report file exceeds size limit (${fst.size} > ${maxBytes}): ${name}`,
      );
    }
    const buf = Buffer.allocUnsafe(fst.size);
    let offset = 0;
    while (offset < fst.size) {
      const read = readSync(fd, buf, offset, fst.size - offset, offset);
      if (read === 0) throw Error("Unexpected EOF in report: " + name);
      offset += read;
    }
    const end = fstatSync(fd);
    if (end.size !== fst.size || end.mtimeMs !== fst.mtimeMs)
      throw Error("Report changed during read: " + name);
    return { bytes: buf, mtimeMs: fst.mtimeMs };
  } finally {
    closeSync(fd);
  }
}

export function readContainedRegularFile(root: string, cwd: string, name: string, maxBytes = DEFAULT_MAX_REPORT_BYTES): string {
  const report = readReportBytes(root, cwd, name, maxBytes);
  if (!report) throw Object.assign(Error("Missing report: " + name), { code: "ENOENT" });
  return report.bytes.toString("utf8");
}
