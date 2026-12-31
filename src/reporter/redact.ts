import { homedir } from "node:os";
import {
  isStrongSecretKeyName,
  LOCAL_VENDOR_PATTERNS,
  PRIVATE_KEY_MARKER_RE,
  URL_SECRET_QUERY_RE,
  URL_USERINFO_LOCAL_RE,
} from "./secret-patterns";

const home = homedir()
  .replace(/[.*+?^$()|[\]{}]/g, "\\$&")
  .replace(/[\\/]/g, "[\\\\/]");
const userPath =
  home.length > 5
    ? new RegExp(
        home + "(?=[\\\\/\\s'\"),:;} >\\]]|$)",
        process.platform === "win32" ? "gi" : "g",
      )
    : null;
const masked = "[REDACTED]";

function redactPrivateKeys(text: string): string {
  const chunks: string[] = [];
  let copied = 0;
  let label: string | undefined;
  // Walk markers once. An unterminated key remains sensitive through EOF.
  for (const marker of text.matchAll(PRIVATE_KEY_MARKER_RE)) {
    if (label === undefined && marker[1] === "BEGIN") {
      chunks.push(text.slice(copied, marker.index), masked);
      label = marker[2];
    } else if (marker[1] === "END" && marker[2] === label) {
      copied = marker.index + marker[0].length;
      label = undefined;
    }
  }
  if (label === undefined) chunks.push(text.slice(copied));
  return chunks.join("");
}

function quotedValueEnd(text: string, start: number): number {
  const quote = text[start];
  let end = start + 1;
  while (end < text.length) {
    const char = text[end++];
    if (char === "\\" && end < text.length) end++;
    else if (char === quote) break;
  }
  return end;
}

function escapedQuotedValueEnd(text: string, start: number): number {
  const quote = text[start + 1];
  let i = start + 2;
  while (i < text.length) {
    if (text.startsWith("\\\\\\\\", i)) i += 4;
    else if (text.startsWith("\\\\\\" + quote, i)) i += 4;
    else if (text[i] === "\\" && text[i + 1] === quote) return i + 2;
    else if (text[i] === quote) return i;
    else i++;
  }
  return i;
}

type IndentMetrics = { c: number; v4: number; v8: number };

function measureIndent(ws: string): IndentMetrics {
  let c = 0;
  let v4 = 0;
  let v8 = 0;
  for (let i = 0; i < ws.length; i++) {
    c++;
    if (ws.charCodeAt(i) === 9) {
      v4 += 4 - (v4 % 4);
      v8 += 8 - (v8 % 8);
    } else {
      v4++;
      v8++;
    }
  }
  return { c, v4, v8 };
}

function isContinuationIndent(next: IndentMetrics, hdr: IndentMetrics): boolean {
  return next.c > hdr.c || next.v4 > hdr.v4 || next.v8 > hdr.v8;
}

function redactAssignments(text: string): string {
  // Claim line-oriented headers before the general multiline assignment prefix.
  const prefix =
    /(?<![\w-"'\\])(Authorization|Proxy-Authorization|Cookie|Set-Cookie)[^\S\r\n]*:[^\S\r\n]*|(?<![\w-])(?:--)?([A-Za-z_][\w-]*)(?:\\?["'])?\s*[:=]\s*|(?<![\w-])--([A-Za-z_][\w-]*)[^\S\r\n]+/gi;
  const plain = /[^\s,;"'\\]+/y;
  const alreadyMasked = /^\[REDACTED(?::[A-Z_]+)?\][}\])]*$/;
  const schemeTail = /[^\S\r\n]+[^\s"',;\\]+/y;
  const lineValue = /[^\r\n]*/y;
  const fold = /(?:\r\n|\n|\r)([^\S\r\n]*)/y;
  const chunks: string[] = [];
  let copied = 0;
  for (let key; (key = prefix.exec(text));) {
    let start = prefix.lastIndex;
    if (key[1]) {
      let lineStart = key.index;
      while (lineStart > 0 && text[lineStart - 1] !== "\n" && text[lineStart - 1] !== "\r") {
        lineStart--;
      }
      const lead = text.slice(lineStart, key.index);
      if (/^[^\S\r\n]*$/.test(lead)) {
        const hdrIndent = measureIndent(lead);
        // Fail-closed: any line strictly deeper under c, v4, or v8 belongs to this header.
        for (;;) {
          lineValue.lastIndex = start;
          lineValue.test(text);
          const end = lineValue.lastIndex;
          if (end > start) {
            chunks.push(text.slice(copied, start), masked);
            copied = end;
          }
          prefix.lastIndex = fold.lastIndex = end;
          const next = fold.exec(text);
          if (!next) break;
          const indentStr = next[1];
          const afterIndentPos = fold.lastIndex;
          const atEol =
            afterIndentPos >= text.length ||
            text[afterIndentPos] === "\n" ||
            text[afterIndentPos] === "\r";
          if (atEol) {
            if (indentStr.length === 0) break; // truly empty line terminates header block
            start = afterIndentPos; // whitespace-only line continues header block
            continue;
          }
          if (!isContinuationIndent(measureIndent(indentStr), hdrIndent)) break;
          start = afterIndentPos;
        }
        continue;
      }
      if (key.index > 0 && (text[key.index - 1] === '"' || text[key.index - 1] === "'")) {
        const quote = text[key.index - 1];
        let end = start;
        while (end < text.length && text[end] !== "\n" && text[end] !== "\r") {
          if (text[end] === "\\" && end + 1 < text.length) {
            end += 2;
            continue;
          }
          if (text[end] === quote) break;
          end++;
        }
        if (end > start) {
          chunks.push(text.slice(copied, start), masked);
          copied = prefix.lastIndex = end;
        }
        continue;
      }
    } else {
      if (key[2] && key.index > 0 && (text[key.index - 1] === "?" || text[key.index - 1] === "&")) {
        continue;
      }
      if (!isStrongSecretKeyName(key[2] ?? key[3])) continue;
      if (key[3] && text[start] === "-") continue;
    }
    let end: number;
    if (text[start] === "\\" && (text[start + 1] === '"' || text[start + 1] === "'")) {
      end = escapedQuotedValueEnd(text, start);
    } else if (text[start] === '"' || text[start] === "'") {
      end = quotedValueEnd(text, start);
    } else {
      plain.lastIndex = start;
      if (!plain.test(text)) continue;
      end = plain.lastIndex;
      const val = text.slice(start, end);
      if (alreadyMasked.test(val)) {
        prefix.lastIndex = end;
        continue;
      }
      // A plain assignment may begin a two-word authorization credential.
      if (/\b(?:Bearer|Basic|Digest|Token)$/i.test(val)) {
        schemeTail.lastIndex = end;
        if (schemeTail.test(text)) end = schemeTail.lastIndex;
      }
    }
    chunks.push(text.slice(copied, start), masked);
    copied = prefix.lastIndex = end;
  }
  return chunks.length ? chunks.join("") + text.slice(copied) : text;
}

export function redact(s: string) {
  let text = redactPrivateKeys(userPath ? s.replace(userPath, "~") : s)
    .replace(URL_USERINFO_LOCAL_RE, "$1" + masked + "$2")
    .replace(URL_SECRET_QUERY_RE, "$1" + masked)
    .replace(
      /(?:[A-Za-z]:[\\/]Users|\/Users|\/home)[\\/][^\\/\s"',;:)}>\]]+/gi,
      "~",
    );
  text = redactAssignments(text).replace(
    /(\b(?:Bearer|Basic)\s+)[^\s"',;\\]+/gi,
    "$1" + masked,
  );
  for (const re of LOCAL_VENDOR_PATTERNS) {
    text = text.replace(re, masked);
  }
  return text;
}

export function sanitize<T>(data: T): T {
  return JSON.parse(
    JSON.stringify(data, (_key, v) => (typeof v === "string" ? redact(v) : v)),
  );
}
