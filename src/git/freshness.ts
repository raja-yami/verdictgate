import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { closeSync, existsSync, lstatSync, openSync, readSync } from "node:fs";
import { dirname, join } from "node:path";
import { normalizePath } from "../scanner/glob";

export type SafeGitResult =
  | { ok: true; out: string }
  | {
      ok: false;
      reason: "spawn" | "exit" | "timeout" | "overflow";
      message: string;
    };

export type FingerprintOptions = {
  timeoutMs?: number;
  maxBuffer?: number;
  maxFileBytes?: number;
};

export type FingerprintCapture = {
  ok: boolean;
  algorithm: "sha256";
  digest: string | null;
  entries: number;
  ignored: number;
  readFailures: number;
  gitFailures: number;
  reason: string | null;
};

export type PorcelainEntry = {
  xy: string;
  path: string;
  orig?: string;
};

const CACHE_SEGMENTS = new Set([
  "coverage",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  ".tox",
  ".nyc_output",
  ".vitest",
]);

const DEFAULT_GIT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_BUFFER = 16 * 1024 * 1024;
const DEFAULT_MAX_FILE_BYTES = 64 * 1024 * 1024;
const CHUNK_SIZE = 64 * 1024;

export function isIgnoredForFreshness(
  relPath: string,
  xy: string,
  ignoredExact: Set<string>,
): boolean {
  const norm = normalizePath(relPath);
  if (ignoredExact.has(norm)) return true;
  // Cache directories/extensions are only ignored for untracked or gitignored entries.
  const isUntracked = xy === "??" || xy === "!!";
  if (!isUntracked) return false;
  if (/\.(?:pyc|pyo)$/i.test(norm)) return true;
  const parts = norm.split("/");
  if (parts.includes("__pycache__")) return true;
  for (const dir of parts.slice(0, -1)) {
    if (/^(?:src|lib|app)$/i.test(dir)) return false;
    if (CACHE_SEGMENTS.has(dir.toLowerCase())) return true;
  }
  return /(?:^|\/)\.(?:eslintcache|coverage)$|\.tsbuildinfo$/i.test(norm);
}

export function safeGit(
  args: string[],
  opts?: { timeoutMs?: number; maxBuffer?: number },
): SafeGitResult {
  try {
    let env: NodeJS.ProcessEnv | undefined;
    if (
      !process.env.GIT_DIR &&
      !process.env.GIT_CEILING_DIRECTORIES &&
      existsSync(join(process.cwd(), ".git"))
    ) {
      const ceiling = dirname(process.cwd());
      if (ceiling !== process.cwd()) {
        env = { ...process.env, GIT_CEILING_DIRECTORIES: ceiling };
      }
    }
    const out = execFileSync("git", ["-c", "core.quotePath=false", ...args], {
      encoding: "utf8",
      timeout: opts?.timeoutMs ?? DEFAULT_GIT_TIMEOUT_MS,
      maxBuffer: opts?.maxBuffer ?? DEFAULT_MAX_BUFFER,
      stdio: ["ignore", "pipe", "pipe"],
      ...(env ? { env } : {}),
    });
    return { ok: true, out };
  } catch (err) {
    const e = err as NodeJS.ErrnoException & {
      status?: number | null;
      signal?: string | null;
      killed?: boolean;
    };
    const code = e?.code;
    if (code === "ETIMEDOUT" || (e?.killed && e?.signal === "SIGTERM")) {
      return {
        ok: false,
        reason: "timeout",
        message: `git ${args[0] ?? ""} timed out`,
      };
    }
    if (code === "ENOBUFS" || code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
      return {
        ok: false,
        reason: "overflow",
        message: `git ${args[0] ?? ""} output exceeded buffer limit`,
      };
    }
    if (
      e?.status === undefined &&
      (code === "ENOENT" || code === "EACCES" || code === "EPERM")
    ) {
      return {
        ok: false,
        reason: "spawn",
        message: `git ${args[0] ?? ""} failed to spawn (${code})`,
      };
    }
    return {
      ok: false,
      reason: "exit",
      message: `git ${args[0] ?? ""} exited with status ${e?.status ?? "unknown"}`,
    };
  }
}

export function parsePorcelainZ(statusRaw: string): PorcelainEntry[] {
  const tokens = statusRaw.split("\0");
  const entries: PorcelainEntry[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const entry = tokens[i];
    if (!entry || entry.length < 4) continue;
    const xy = entry.slice(0, 2);
    const path = entry.slice(3);
    if (xy.includes("R") || xy.includes("C")) {
      const orig = tokens[++i] ?? "";
      entries.push({ xy, path, orig });
    } else {
      entries.push({ xy, path });
    }
  }
  return entries;
}

function hashFileStreaming(
  filePath: string,
  hash: ReturnType<typeof createHash>,
): void {
  const fd = openSync(filePath, "r");
  const buf = Buffer.allocUnsafe(CHUNK_SIZE);
  try {
    while (true) {
      const bytesRead = readSync(fd, buf, 0, CHUNK_SIZE, null);
      if (bytesRead === 0) break;
      hash.update(bytesRead === CHUNK_SIZE ? buf : buf.subarray(0, bytesRead));
    }
  } finally {
    closeSync(fd);
  }
}

export function captureFingerprint(
  ignoredPaths: string[] = [],
  opts?: FingerprintOptions,
): FingerprintCapture {
  const ignoredSet = new Set(ignoredPaths.map((p) => normalizePath(p)));
  const maxFileBytes = opts?.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const gitOpts = {
    timeoutMs: opts?.timeoutMs,
    maxBuffer: opts?.maxBuffer,
  };
  const hash = createHash("sha256");
  let gitFailures = 0;
  let readFailures = 0;
  let entries = 0;
  let ignored = 0;
  let reason: string | null = null;
  const recordFailure = (msg: string) => {
    if (!reason) reason = msg;
  };

  let head = "UNBORN";
  const headRes = safeGit(["rev-parse", "--verify", "HEAD"], gitOpts);
  if (headRes.ok) {
    head = headRes.out.trim();
  } else if (headRes.reason === "exit") {
    const symRes = safeGit(["symbolic-ref", "-q", "HEAD"], gitOpts);
    if (symRes.ok && symRes.out.trim()) {
      head = "UNBORN";
    } else {
      gitFailures++;
      recordFailure(
        symRes.ok ? "Unable to resolve HEAD" : symRes.message,
      );
    }
  } else {
    gitFailures++;
    recordFailure(headRes.message);
  }
  if (gitFailures > 0) {
    return {
      ok: false,
      algorithm: "sha256",
      digest: null,
      entries,
      ignored,
      readFailures,
      gitFailures,
      reason,
    };
  }
  hash.update("HEAD:" + head + "\0");

  const statusRes = safeGit(
    ["status", "--porcelain=v1", "-z", "--untracked-files=all"],
    gitOpts,
  );
  if (!statusRes.ok) {
    gitFailures++;
    recordFailure(statusRes.message);
    return {
      ok: false,
      algorithm: "sha256",
      digest: null,
      entries,
      ignored,
      readFailures,
      gitFailures,
      reason,
    };
  }

  const parsed = parsePorcelainZ(statusRes.out);
  const kept: PorcelainEntry[] = [];
  for (const item of parsed) {
    const ignoreTarget = isIgnoredForFreshness(item.path, item.xy, ignoredSet);
    const ignoreOrig = item.orig
      ? isIgnoredForFreshness(item.orig, item.xy, ignoredSet)
      : true;
    if (ignoreTarget && ignoreOrig) {
      ignored++;
      continue;
    }
    kept.push(item);
  }

  kept.sort((a, b) => {
    if (a.path !== b.path) return a.path < b.path ? -1 : 1;
    const ao = a.orig ?? "";
    const bo = b.orig ?? "";
    if (ao !== bo) return ao < bo ? -1 : 1;
    return a.xy < b.xy ? -1 : a.xy > b.xy ? 1 : 0;
  });

  for (const item of kept) {
    entries++;
    hash.update(item.xy + "\0" + item.path + "\0" + (item.orig ?? "") + "\0");
    let st;
    try {
      st = lstatSync(item.path);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        hash.update("MISSING");
      } else {
        readFailures++;
        recordFailure(`Cannot stat ${item.path} (${code ?? "error"})`);
      }
      hash.update("\0");
      continue;
    }
    if (st.isFile()) {
      hash.update("S:" + st.size + "\0");
      if (st.size > maxFileBytes) {
        readFailures++;
        recordFailure(
          `File ${item.path} (${st.size} bytes) exceeds freshness hash budget (${maxFileBytes} bytes)`,
        );
      } else {
        try {
          hashFileStreaming(item.path, hash);
        } catch (err) {
          const code = (err as NodeJS.ErrnoException).code;
          if (code === "ENOENT") {
            hash.update("MISSING");
          } else {
            readFailures++;
            recordFailure(`Cannot read ${item.path} (${code ?? "error"})`);
          }
        }
      }
    } else {
      hash.update("NONFILE:" + st.mode);
    }
    hash.update("\0");
  }

  const ok = gitFailures === 0 && readFailures === 0;
  return {
    ok,
    algorithm: "sha256",
    digest: ok ? hash.digest("hex") : null,
    entries,
    ignored,
    readFailures,
    gitFailures,
    reason,
  };
}
