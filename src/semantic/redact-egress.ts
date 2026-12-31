// Fail-closed egress redaction (N01). Builds the only payload that the
// semantic layer is ever allowed to send off the machine.
//
// Layers, in order:
//   1. sensitive-path denylist (whole file dropped, listed in droppedFiles)
//   2. safe line selection: `+` lines plus at most 2 unchanged context lines,
//      deleted `-` lines are never read
//   3. path normalisation (user home / absolute prefixes masked)
//   4. redaction: PEM, vendor tokens, key/value secrets, URL credentials,
//      auth headers, Shannon entropy, PII and internal network names
//   5. fail-closed rescan: any hunk that still looks secret-bearing is dropped
//   6. payload budget (24 KiB / 20 files), honest `truncated`, sha256
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import {
  classifySecretKeyName,
  CLI_SECRET_FLAG_RE,
  CONN_STRING_SECRET_RE,
  EGRESS_VENDOR_PATTERNS,
  URL_SECRET_QUERY_RE,
  URL_USERINFO_EGRESS_RE,
} from "../reporter/secret-patterns";
import type { Line } from "../types";
import type {
  EgressFile,
  EgressHunk,
  EgressLine,
  EgressPayload,
} from "./types";

export const EGRESS_FORMAT = "verdictgate-egress/1";
export const DEFAULT_MAX_BYTES = 24 * 1024;
export const DEFAULT_MAX_FILES = 20;
export const MAX_CONTEXT_LINES = 2;
export const ENTROPY_THRESHOLD = 4.5;
export const ENTROPY_MIN_LENGTH = 20;

const MASK = "[REDACTED]";
const tag = (kind: string) => `[REDACTED:${kind}]`;
const isMasked = (v: string) => /^\[REDACTED(?::[A-Z_]+)?\]$/.test(v.trim());

const CODE_EXT =
  /\.(?:[cm]?[jt]sx?|py|pyi|go|rs|java|kts?|rb|php|cs|swift|scala|c|cc|cpp|h|hpp|vue|svelte)$/i;

// ---------------------------------------------------------------------------
// 1. Sensitive-path denylist
// ---------------------------------------------------------------------------

export function isSensitivePath(path: string): boolean {
  const lower = path.replaceAll("\\", "/").toLowerCase();
  const base = lower.split("/").pop() ?? lower;
  if (/(?:^|\/)\.(?:ssh|aws|gnupg|docker)\//.test(lower)) return true;
  if (/^\.env(?:\..+)?$/.test(base) || base === ".envrc") return true;
  if (/\.(?:pem|key|p12|pfx|jks|keystore|tfvars)$/.test(base)) return true;
  if (/^id_(?:rsa|ed25519|ecdsa|dsa)/.test(base)) return true;
  if (
    [
      ".npmrc",
      ".pypirc",
      ".netrc",
      "_netrc",
      ".git-credentials",
      ".htpasswd",
      "kubeconfig",
    ].includes(base)
  )
    return true;
  if (/\.tfstate(?:\..+)?$/.test(base)) return true;
  if (base.endsWith(".kubeconfig")) return true;
  // Config/key files named after secrets; regular source files are kept and
  // go through content redaction instead.
  if (/credential|secret/.test(base) && !CODE_EXT.test(base)) return true;
  return false;
}

// ---------------------------------------------------------------------------
// 3. Path normalisation
// ---------------------------------------------------------------------------

function escapeRe(s: string): string {
  return s.replace(/[.*+?^$()|[\]{}\\]/g, "\\$&");
}

const HOME = homedir().replaceAll("\\", "/");
const HOME_RE =
  HOME.length > 5
    ? new RegExp(
        escapeRe(HOME).replaceAll("/", "[\\\\/]+") +
          "(?=[\\\\/\\s'\"`),:;}>\\]]|$)",
        "gi",
      )
    : null;
const USER_DIR_RE =
  /(?:[A-Za-z]:[\\/]+(?:Users|Documents and Settings)|\/Users|\/home)[\\/]+[^\\/\s"'`,;:)}>\]]+/gi;

function maskUserPaths(text: string): { text: string; n: number } {
  let n = 0;
  let out = HOME_RE
    ? text.replace(HOME_RE, () => {
        n++;
        return "~";
      })
    : text;
  out = out.replace(USER_DIR_RE, () => {
    n++;
    return "~";
  });
  return { text: out, n };
}

export function normalizeEgressPath(path: string): string {
  let p = maskUserPaths(path.replaceAll("\\", "/")).text;
  if (/^[A-Za-z]:\//.test(p) || p.startsWith("/")) {
    const parts = p.split("/").filter(Boolean);
    p = "<abs>/" + parts.slice(-2).join("/");
  }
  return p;
}

// ---------------------------------------------------------------------------
// 4. Redaction
// ---------------------------------------------------------------------------

export function shannonEntropy(s: string): number {
  if (!s) return 0;
  const counts = new Map<string, number>();
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let h = 0;
  for (const c of counts.values()) {
    const p = c / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

function isCamelIdentifier(s: string): boolean {
  if (!/^[A-Za-z]+$/.test(s)) return false;
  const parts = s.split(/(?=[A-Z])/);
  return parts.every((p) => p.length >= 2 && /[aeiouy]/i.test(p));
}

function secretLike(raw: string, minLength = 8): boolean {
  const v = raw.replace(/[;,]+$/, "");
  if (v.length < minLength || isMasked(v)) return false;
  if (/[()[\]{}<>\s]/.test(v)) return false;
  if (/^[A-Za-z_$]+(?:[._-][A-Za-z_$]+)*$/.test(v)) return false;
  return /\d/.test(v) || shannonEntropy(v) >= 3.5;
}

const TYPE_WORDS = new Set([
  "string",
  "number",
  "boolean",
  "any",
  "unknown",
  "str",
  "int",
  "bytes",
  "none",
  "null",
  "undefined",
  "true",
  "false",
  "optional",
]);

type Counter = { n: number };

const FULL_LINE_HEADER_LINE_RE =
  /^(\s*(?:-\s+)?)(authorization|proxy-authorization|cookie|set-cookie)(\s*:\s*)(.+)$/i;
const INLINE_QUOTED_HEADER_RE =
  /(["'`])(\s*(?:authorization|proxy-authorization|cookie|set-cookie)\s*:\s*)([^"'`\r\n]+)\1/gi;

function redactLineInner(text: string, codeFile: boolean, c: Counter): string {
  if (!/\S/.test(text)) return text;
  let t = text;
  const hit = (out: string) => {
    c.n++;
    return out;
  };

  // Single-line PEM / PGP private key block, e.g. JSON `"private_key": "-----BEGIN ...\n..."`.
  t = t.replace(
    /-----BEGIN [A-Z0-9 ]+-----[\s\S]*?(?:-----END [A-Z0-9 ]+-----|$)/g,
    () => hit(tag("PEM")),
  );

  // Full-line sensitive headers (Authorization, Proxy-Authorization, Cookie, Set-Cookie) -> EOL.
  t = t.replace(
    FULL_LINE_HEADER_LINE_RE,
    (m, pre: string, name: string, sep: string, rest: string) => {
      const trimmed = rest.trim();
      if (!trimmed || isMasked(trimmed)) return m;
      // Preserve quoted JSON/YAML object properties for the quoted key/value rule below.
      if (/^(?:\\?["'`])/.test(trimmed)) return m;
      const bare = trimmed.replace(/[;,]+$/, "").trim();
      if (codeFile && TYPE_WORDS.has(bare.toLowerCase())) return m;
      return hit(`${pre}${name}${sep}${MASK}`);
    },
  );
  // Inline quoted sensitive header strings, e.g. `curl -H "Authorization: Bearer ..."`.
  t = t.replace(
    INLINE_QUOTED_HEADER_RE,
    (m, q: string, hdr: string, val: string) =>
      isMasked(val) ? m : hit(`${q}${hdr}${MASK}${q}`),
  );

  // URL credentials (user:pass@host), user may be empty (redis://:pass@).
  t = t.replace(
    URL_USERINFO_EGRESS_RE,
    (m, scheme: string, user: string, pass: string) =>
      isMasked(pass) ? m : hit(`${scheme}${user ? MASK : ""}:${MASK}@`),
  );

  for (const re of EGRESS_VENDOR_PATTERNS) t = t.replace(re, () => hit(tag("TOKEN")));

  // Authorization schemes.
  t = t.replace(
    /\b(Bearer|Token|Basic|Digest)(\s+)([A-Za-z0-9._~+/=-]{8,})/gi,
    (m, scheme: string, sp: string, v: string) =>
      isMasked(v) ||
      isCamelIdentifier(v) ||
      !(
        /\d/.test(v) ||
        v.endsWith("=") ||
        (/[a-z]/.test(v) && /[A-Z]/.test(v))
      )
        ? m
        : hit(`${scheme}${sp}${MASK}`),
  );

  // Azure / connection-string style secrets.
  t = t.replace(
    CONN_STRING_SECRET_RE,
    (m, k: string, v: string) => (isMasked(v) ? m : hit(`${k}=${MASK}`)),
  );
  // Signed URLs and credential query parameters.
  t = t.replace(
    URL_SECRET_QUERY_RE,
    (m, k: string, v: string) => (isMasked(v) ? m : hit(k + MASK)),
  );

  // CLI flags.
  t = t.replace(
    CLI_SECRET_FLAG_RE,
    (m, k: string, v: string) =>
      isMasked(v) || v.startsWith("-") || v.startsWith("$") || !v.replace(/["']/g, "")
        ? m
        : hit(k + MASK),
  );

  // Quoted key/value: name = "value", name: 'value', "name": "value",
  // name: str = "value", name == "value".
  t = t.replace(
    /(?<![\w$.-])(["']?)([A-Za-z_$][\w$.-]*)\1(\s*(?::\s*[A-Za-z_][\w.[\]|, ]{0,40}?\s*)?(?:===?|!==?|:=|=>|[:=])\s*)(["'`])((?:\\.|(?!\4)[^\\\n])*)\4/g,
    (m, q: string, name: string, op: string, quote: string, v: string) => {
      const kind = classifySecretKeyName(name);
      if (!kind || !v || isMasked(v)) return m;
      if (kind === "weak" && !secretLike(v, 16)) return m;
      return hit(`${q}${name}${q}${op}${quote}${MASK}${quote}`);
    },
  );
  // Escaped JSON key/value: \"password\":\"hunter2\", \"Cookie\":\"session=abc\".
  t = t.replace(
    /(?<![\w$.-])(\\["'])([A-Za-z_$][\w$.-]*)\1(\s*:\s*)(\\["'])((?:\\\\\\\\|\\\\\\["']|\\\\[^\\"'\r\n]|[^\\\r\n])*)\4/g,
    (m, q: string, name: string, op: string, vq: string, v: string) => {
      const kind = classifySecretKeyName(name);
      if (!kind || !v || isMasked(v)) return m;
      if (kind === "weak" && !secretLike(v, 16)) return m;
      return hit(`${q}${name}${q}${op}${vq}${MASK}${vq}`);
    },
  );
  // obj["NAME"] = "value"
  t = t.replace(
    /(\[\s*["']([\w.-]+)["']\s*\]\s*=\s*)(["'`])((?:\\.|(?!\3)[^\\\n])*)\3/g,
    (m, pre: string, name: string, quote: string, v: string) => {
      const kind = classifySecretKeyName(name);
      if (!kind || !v || isMasked(v)) return m;
      if (kind === "weak" && !secretLike(v, 16)) return m;
      return hit(`${pre}${quote}${MASK}${quote}`);
    },
  );
  // setter("NAME", "value")
  t = t.replace(
    /(\b(?:setenv|putenv|set|setItem|append|header|setHeader|add|put)\s*\(\s*["']([\w.-]+)["']\s*,\s*)(["'`])((?:\\.|(?!\3)[^\\\n])*)\3/g,
    (m, pre: string, name: string, quote: string, v: string) => {
      const kind = classifySecretKeyName(name);
      if (!kind || !v || isMasked(v)) return m;
      if (kind === "weak" && !secretLike(v, 16)) return m;
      return hit(`${pre}${quote}${MASK}${quote}`);
    },
  );
  // XML/.config: <add key="DbPassword" value="..."/>
  t = t.replace(
    /(\b(?:key|name)\s*=\s*"([\w.:-]+)"\s+value\s*=\s*")([^"]*)(")/gi,
    (m, pre: string, name: string, v: string, end: string) =>
      classifySecretKeyName(name) === "strong" && v && !isMasked(v)
        ? hit(pre + MASK + end)
        : m,
  );

  // Unquoted env/yaml/ini style assignment at line start.
  t = t.replace(
    /^(\s*(?:-\s+)?(?:export\s+|set\s+|\$env:)?)(["']?)([A-Za-z_][\w.-]*)\2(\s*[=:]\s*)([^\s"'`#;,][^\s"'`;,]*)/,
    (m, pre: string, q: string, name: string, op: string, v: string) => {
      const kind = classifySecretKeyName(name);
      if (!kind || isMasked(v)) return m;
      if (/[()[\]{}]/.test(v) || /^[$%]/.test(v)) return m;
      if (/^(?:process\.env|os\.environ|env\.)/i.test(v)) return m;
      if (TYPE_WORDS.has(v.toLowerCase())) return m;
      const ok =
        kind === "strong" ? !codeFile || secretLike(v) : secretLike(v, 16);
      return ok ? hit(`${pre}${q}${name}${q}${op}${MASK}`) : m;
    },
  );

  // Shannon entropy for long continuous tokens.
  const importLine = /^\s*(?:import\b|from\b|export\b.*\bfrom\b|.*\brequire\s*\()/.test(t);
  t = t.replace(/[A-Za-z0-9+/=_-]{20,}/g, (m) => {
    const core = m.replace(/^[-_/=+]+|[-_/=+]+$/g, "");
    if (core.length < ENTROPY_MIN_LENGTH) return m;
    if (importLine && core.includes("/")) return m;
    if (isCamelIdentifier(core)) return m;
    if (/^[a-z]+(?:[-_/][a-z]+)*$/.test(core)) return m;
    if (shannonEntropy(core) <= ENTROPY_THRESHOLD) return m;
    return hit(m.replace(core, tag("HIGH_ENTROPY")));
  });

  // PII: email, phone numbers.
  if (t.includes("@")) {
    t = t.replace(
      /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g,
      () => hit(tag("EMAIL")),
    );
  }
  t = t.replace(
    /(?<![\w)\]])\+\d{1,3}[ .-]?\(?\d{1,4}\)?(?:[ .-]?\d{2,4}){2,4}\b/g,
    () => hit(tag("PHONE")),
  );
  t = t.replace(/\(\d{3}\)\s?\d{3}[-.]\d{4}\b/g, () => hit(tag("PHONE")));
  t = t.replace(/\b\d{3}[-.]\d{3}[-.]\d{4}\b/g, () => hit(tag("PHONE")));
  t = t.replace(/\b08\d{2}[- ]\d{3,4}[- ]\d{3,4}\b/g, () => hit(tag("PHONE")));

  // Private network addresses and internal host names.
  t = t.replace(
    /\b(?:10(?:\.\d{1,3}){3}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}|192\.168(?:\.\d{1,3}){2})\b/g,
    () => hit(tag("IP")),
  );
  if (/\.(?:internal|local|corp|lan|intranet)\b/i.test(t)) {
    t = t.replace(
      /(?<=["'`=@/]|:\s?|^)(?!this\.|self\.|window\.)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9-]+)*\.(?:internal|local|corp|lan|intranet)\b/gi,
      () => hit(tag("HOST")),
    );
  }

  const paths = maskUserPaths(t);
  c.n += paths.n;
  return paths.text;
}

/** Redact a single line of text (no multi-line PEM state). */
export function redactText(
  text: string,
  filePath = "snippet.txt",
): { text: string; redactions: number } {
  const c: Counter = { n: 0 };
  const out = redactLineInner(text, CODE_EXT.test(filePath), c);
  return { text: out, redactions: c.n };
}

const PEM_BEGIN = /-----BEGIN [A-Z0-9 ]*-----/;
const PEM_END = /-----END [A-Z0-9 ]*-----/;

type HunkRedaction = { lines: string[]; redactions: number; unsafe: boolean };

/** Redact the lines of one hunk; multi-line PEM blocks are tracked. */
export function redactHunkLines(
  lines: readonly string[],
  filePath: string,
): HunkRedaction {
  const codeFile = CODE_EXT.test(filePath);
  const c: Counter = { n: 0 };
  let inPem = false;
  let unsafe = false;
  const out: string[] = [];
  for (const raw of lines) {
    if (inPem) {
      if (PEM_END.test(raw)) {
        inPem = false;
        out.push(
          redactLineInner(raw.replace(/^[\s\S]*?-----END [A-Z0-9 ]*-----/, tag("PEM")), codeFile, c),
        );
      } else out.push(tag("PEM"));
      continue;
    }
    const begin = raw.search(PEM_BEGIN);
    if (begin >= 0 && !PEM_END.test(raw.slice(begin))) {
      inPem = true;
      c.n++;
      out.push(redactLineInner(raw.slice(0, begin), codeFile, c) + tag("PEM"));
      continue;
    }
    if (begin < 0 && PEM_END.test(raw)) {
      // Orphan END: the key body started outside this hunk.
      unsafe = true;
    }
    out.push(redactLineInner(raw, codeFile, c));
  }
  if (inPem) unsafe = true; // truncated PEM block
  if (!unsafe && hasResidualSecret(out, filePath)) unsafe = true;
  return { lines: out, redactions: c.n, unsafe };
}

// ---------------------------------------------------------------------------
// 5. Fail-closed rescan
// ---------------------------------------------------------------------------

/**
 * True when already-redacted lines still contain a raw secret candidate:
 * PEM markers, `PRIVATE KEY`, base64 key-body lines, or anything the
 * redactor would still change (redaction must be idempotent).
 */
const INLINE_QUOTED_HEADER_CHECK_RE =
  /(["'`])\s*(?:authorization|proxy-authorization|cookie|set-cookie)\s*:\s*([^"'`\r\n]+)\1/i;
const STRONG_TRAILING_RESIDUAL_RE =
  /^\s*(?:-\s+)?(?:export\s+|set\s+|\$env:)?([A-Za-z_][\w.-]*)\s*[=:]\s*\[REDACTED(?::[A-Z_]+)?\][ \t]+(?!(?:#|\/\/))\S/;
const SCHEME_RESIDUAL_RE =
  /(?:[:=]\s*|["'`])(?:Bearer|Basic|Digest)\s+(?!\[REDACTED)[^\s"'`,;]{4,}/i;

export function hasResidualSecret(
  lines: readonly string[],
  filePath = "snippet.txt",
): boolean {
  const codeFile = CODE_EXT.test(filePath);
  for (const line of lines) {
    if (!/\S/.test(line)) continue;
    if (/-----(?:BEGIN|END)\b/.test(line) || /PRIVATE KEY/i.test(line))
      return true;
    if (/^\s*[A-Za-z0-9+/]{60,}={0,2}\s*$/.test(line)) return true;

    const hdr = FULL_LINE_HEADER_LINE_RE.exec(line);
    if (hdr) {
      const trimmed = hdr[4].trim();
      const bare = trimmed.replace(/[;,]+$/, "").trim();
      if (
        trimmed &&
        !/^(?:\\?["'`])/.test(trimmed) &&
        !(codeFile && TYPE_WORDS.has(bare.toLowerCase())) &&
        !isMasked(trimmed)
      ) {
        return true;
      }
    }

    const inlineHdr = INLINE_QUOTED_HEADER_CHECK_RE.exec(line);
    if (inlineHdr && !isMasked(inlineHdr[2])) return true;

    const trail = STRONG_TRAILING_RESIDUAL_RE.exec(line);
    if (trail && classifySecretKeyName(trail[1]) === "strong") return true;

    if (SCHEME_RESIDUAL_RE.test(line)) return true;

    const c: Counter = { n: 0 };
    redactLineInner(line, codeFile, c);
    if (c.n > 0) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// 2 + 6. Line selection, budget and payload assembly
// ---------------------------------------------------------------------------

export type EgressContext = { readonly after: string };

export type EgressInput = {
  readonly sets: readonly (readonly Line[])[];
  /** Post-change file contents used only for unchanged context lines. */
  readonly contexts?: ReadonlyMap<string, EgressContext>;
  /** Files to send first (e.g. files with deterministic findings). */
  readonly priorityFiles?: readonly string[];
  readonly maxBytes?: number;
  readonly maxFiles?: number;
  readonly contextLines?: number;
};

const RISKY_PATH =
  /(?:^|[/._-])(?:auth\w*|login|session|token|permissions?|acl|security|crypto|password|tests?|specs?|__tests__)(?:[/._-]|$)/i;

export function canonicalPayload(files: readonly EgressFile[]): string {
  return JSON.stringify({ format: EGRESS_FORMAT, files });
}

const byteLen = (s: string) => Buffer.byteLength(s, "utf8");
const clean = (s: string) =>
  s.replace(/\r$/, "").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "");

type Candidate = { path: string; source: string; hunks: EgressHunk[] };

function selectHunks(
  rows: Map<number, string>,
  context: EgressContext | undefined,
  ctxLines: number,
): EgressHunk[] {
  const after = context?.after.split(/\r?\n/);
  const included = new Map<number, EgressLine>();
  for (const [line, text] of rows)
    included.set(line, { line, text: clean(text), added: true });
  if (after && ctxLines > 0) {
    for (const line of rows.keys()) {
      for (let d = -ctxLines; d <= ctxLines; d++) {
        const n = line + d;
        if (n < 1 || n > after.length || included.has(n)) continue;
        included.set(n, { line: n, text: clean(after[n - 1]), added: false });
      }
    }
  }
  const sorted = [...included.values()].sort((a, b) => a.line - b.line);
  const hunks: EgressHunk[] = [];
  let run: EgressLine[] = [];
  const flush = () => {
    if (run.length && run.some((l) => l.added && l.text.trim()))
      hunks.push({ startLine: run[0].line, lines: run });
    run = [];
  };
  for (const l of sorted) {
    if (run.length && l.line !== run[run.length - 1].line + 1) flush();
    run.push(l);
  }
  flush();
  return hunks;
}

export function buildEgressPayload(input: EgressInput): EgressPayload {
  const maxBytes = input.maxBytes ?? DEFAULT_MAX_BYTES;
  const maxFiles = input.maxFiles ?? DEFAULT_MAX_FILES;
  const ctxLines = Math.max(
    0,
    Math.min(MAX_CONTEXT_LINES, input.contextLines ?? MAX_CONTEXT_LINES),
  );
  const priority = new Set(
    (input.priorityFiles ?? []).map((f) => f.replaceAll("\\", "/")),
  );

  // Only `+` rows are ever read; deleted rows are discarded here.
  const byFile = new Map<string, Map<number, string>>();
  for (const rows of input.sets) {
    for (const r of rows) {
      if (!r.added || r.managed) continue;
      const file = r.file.replaceAll("\\", "/");
      let m = byFile.get(file);
      if (!m) byFile.set(file, (m = new Map()));
      if (!m.has(r.line)) m.set(r.line, r.text);
    }
  }

  const droppedFiles: string[] = [];
  const candidates: Candidate[] = [];
  let redactions = 0;
  let droppedHunks = 0;
  for (const [file, rows] of byFile) {
    if (isSensitivePath(file)) {
      droppedFiles.push(normalizeEgressPath(file));
      continue;
    }
    const path = normalizeEgressPath(file);
    const hunks: EgressHunk[] = [];
    for (const h of selectHunks(rows, input.contexts?.get(file), ctxLines)) {
      const r = redactHunkLines(
        h.lines.map((l) => l.text),
        file,
      );
      redactions += r.redactions;
      if (r.unsafe) {
        droppedHunks++;
        continue;
      }
      hunks.push({
        startLine: h.startLine,
        lines: h.lines.map((l, i) => ({ ...l, text: r.lines[i] })),
      });
    }
    if (hunks.length) candidates.push({ path, source: file, hunks });
  }

  const rank = (f: string) =>
    (priority.has(f) ? 0 : 4) +
    (RISKY_PATH.test(f) ? 0 : 2) +
    (CODE_EXT.test(f) ? 0 : 1);
  candidates.sort(
    (a, b) =>
      rank(a.source) - rank(b.source) ||
      (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
  );

  const chosen: EgressFile[] = [];
  let truncated = false;
  let full = false;
  const size = (files: EgressFile[]) => byteLen(canonicalPayload(files));
  for (const cand of candidates) {
    if (full || chosen.length >= maxFiles) {
      truncated = true;
      break;
    }
    const entry: { path: string; hunks: EgressHunk[] } = {
      path: cand.path,
      hunks: [],
    };
    chosen.push(entry);
    for (const h of cand.hunks) {
      entry.hunks.push(h);
      if (size(chosen) <= maxBytes) continue;
      entry.hunks.pop();
      truncated = true;
      full = true;
      // Keep the largest prefix of this hunk that still fits.
      let lo = 0;
      let hi = h.lines.length - 1;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        entry.hunks.push({ startLine: h.startLine, lines: h.lines.slice(0, mid) });
        const fits = size(chosen) <= maxBytes;
        entry.hunks.pop();
        if (fits) lo = mid;
        else hi = mid - 1;
      }
      if (lo > 0 && h.lines.slice(0, lo).some((l) => l.added))
        entry.hunks.push({ startLine: h.startLine, lines: h.lines.slice(0, lo) });
      break;
    }
    if (!entry.hunks.length) chosen.pop();
  }

  const canonical = canonicalPayload(chosen);
  return {
    files: chosen,
    bytes: byteLen(canonical),
    sha256: createHash("sha256").update(canonical).digest("hex"),
    fileCount: chosen.length,
    hunkCount: chosen.reduce((s, f) => s + f.hunks.length, 0),
    truncated,
    redactions,
    droppedHunks,
    droppedFiles: droppedFiles.sort(),
  };
}
