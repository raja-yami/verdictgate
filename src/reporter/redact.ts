import { homedir } from "node:os";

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
  for (const marker of text.matchAll(/-----(BEGIN|END) ([A-Z ]*PRIVATE KEY)-----/g)) {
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

function redactAssignments(text: string): string {
  // Claim line-oriented headers before the general multiline assignment prefix.
  const prefix = /\b(Authorization|Cookie)[ \t]*:[ \t]*|(?:--)?\b(\w+)["']?\s*[:=]\s*|--(token|password)\s+/gi;
  const sensitive = /password|passwd|secret|token|api_?key|auth/i;
  const plain = /[^\s,;"']+/y;
  const schemeTail = /\s+[^\s"',;]+/y;
  const lineValue = /[^\r\n]*/y;
  const fold = /(?:\r\n|\n)([ \t]*)/y;
  const chunks: string[] = [];
  let copied = 0;
  for (let key; (key = prefix.exec(text));) {
    let start = prefix.lastIndex;
    if (key[1]) {
      let lineStart = key.index;
      while (lineStart > 0 && text[lineStart - 1] !== "\n" && text[lineStart - 1] !== "\r") lineStart--;
      let headerIndent = 0;
      while (text[lineStart + headerIndent] === " " || text[lineStart + headerIndent] === "\t") headerIndent++;
      // A deeper line belongs to this header, even when its value contains a colon.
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
        if (!next || next[1].length <= headerIndent) break;
        start = fold.lastIndex;
      }
      continue;
    }
    if (!sensitive.test(key[2] ?? key[3])) continue;
    let end: number;
    if (text[start] === '"' || text[start] === "'") {
      end = quotedValueEnd(text, start);
    } else {
      plain.lastIndex = start;
      if (!plain.test(text)) continue;
      end = plain.lastIndex;
      // A plain assignment may begin a two-word authorization credential.
      if (/\b(?:Bearer|Basic)$/i.test(text.slice(start, end))) {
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
  const text = redactPrivateKeys(userPath ? s.replace(userPath, "~") : s)
    .replace(
      /(\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:)[^@\s/]+(@)/gi,
      "$1" + masked + "$2",
    )
    .replace(
      /(?:[A-Za-z]:[\\/]Users|\/Users|\/home)[\\/][^\\/\s"',;:)}>\]]+/gi,
      "~",
    );
  return redactAssignments(text)
    .replace(/\b(Bearer|Basic)\s+[^\s"',;]+/gi, "$1 " + masked)
    .replace(
      /\b(?:sk-[\w-]{8,}|gh[pousr]_[\w-]+|github_pat_[\w-]+|npm_[\w-]+|glpat-[\w-]{20,}|xox[abprs]-[\w-]{10,}|AIza[0-9A-Za-z_-]{35}|eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}|(?:AKIA|ASIA)[0-9A-Z]{16})/g,
      masked,
    );
}

export function sanitize<T>(data: T): T {
  return JSON.parse(
    JSON.stringify(data, (_key, v) => (typeof v === "string" ? redact(v) : v)),
  );
}
