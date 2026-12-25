import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { normalizePath } from "../scanner/glob";

const CACHE_SEGMENTS = new Set([
  "coverage",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  ".tox",
  ".nyc_output",
  ".vitest",
]);

function isIgnoredForFreshness(
  relPath: string,
  ignoredExact: Set<string>,
): boolean {
  const norm = normalizePath(relPath);
  if (ignoredExact.has(norm) || /\.(?:pyc|pyo)$/i.test(norm)) return true;
  const parts = norm.split("/");
  if (parts.includes("__pycache__")) return true;
  for (const dir of parts.slice(0, -1)) {
    if (/^(?:src|lib|app)$/i.test(dir)) return false;
    if (CACHE_SEGMENTS.has(dir.toLowerCase())) return true;
  }
  return /(?:^|\/)\.(?:eslintcache|coverage)$|\.tsbuildinfo$/i.test(norm);
}

function safeGit(...args: string[]): string {
  try {
    return execFileSync("git", ["-c", "core.quotePath=false", ...args], {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    return "";
  }
}

export function captureFingerprint(ignoredPaths: string[] = []): string {
  const ignored = new Set(ignoredPaths.map((p) => normalizePath(p)));
  const hash = createHash("sha256");
  const head = safeGit("rev-parse", "--verify", "HEAD").trim() || "UNBORN";
  hash.update("HEAD:" + head + "\0");

  const statusRaw = safeGit(
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=all",
  );
  const tokens = statusRaw.split("\0");
  const entries: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const entry = tokens[i];
    if (!entry) continue;
    const xy = entry.slice(0, 2);
    const file = entry.slice(3);
    if (xy.includes("R") || xy.includes("C")) {
      const orig = tokens[++i] ?? "";
      if (
        !isIgnoredForFreshness(file, ignored) ||
        !isIgnoredForFreshness(orig, ignored)
      ) {
        entries.push(`${xy}:${orig}->${file}`);
      }
    } else if (!isIgnoredForFreshness(file, ignored)) {
      entries.push(`${xy}:${file}`);
    }
  }
  entries.sort();
  for (const e of entries) {
    hash.update(e + "\0");
    const file = e.slice(3).split("->").pop()!;
    try {
      const st = lstatSync(file);
      if (st.isFile()) {
        hash.update("S:" + st.size + "\0");
        if (st.size <= 4 * 1024 * 1024) {
          hash.update(readFileSync(file));
        } else {
          hash.update("M:" + st.mtimeMs);
        }
      } else {
        hash.update("NONFILE:" + st.mode);
      }
    } catch {
      hash.update("MISSING");
    }
    hash.update("\0");
  }
  return hash.digest("hex");
}
