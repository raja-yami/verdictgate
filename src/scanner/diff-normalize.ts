import type { Line } from "../types";

export function normalizeEol(s: string): string {
  return s.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
}

// Tokenize a line's code & literals while ignoring whitespace/EOL differences
// outside strings and comments. Preserves comment/code separation so delimiter
// edits (comment -> executable code) never cancel out.
function normalizeCode(code: string): string {
  const tokens = code.match(/""|===|!==|==|!=|<=|>=|=>|&&|\|\||\w+|[^\s]/g);
  return tokens ? tokens.join("\x1f") : "";
}

export function lineSignature(row: Line): string {
  const code = normalizeCode(row.code ?? row.text);
  const literals = (row.literals ?? []).join("\x1e");
  const comment = normalizeEol(row.comment ?? "").trim();
  return code + "\x1d" + literals + "\x1d" + comment;
}

export function markReformattedLines(rows: Line[]): Array<[Line, Line]> {
  const pairs: Array<[Line, Line]> = [];
  const groups = new Map<string, Line[]>();
  for (const r of rows) {
    const key = r.file + "\x00" + (r.pair ?? "0");
    let list = groups.get(key);
    if (!list) {
      list = [];
      groups.set(key, list);
    }
    list.push(r);
  }
  for (const group of groups.values()) {
    const removedBySig = new Map<string, Line[]>();
    for (const r of group) {
      if (r.added) continue;
      const sig = lineSignature(r);
      if (!sig || sig === "\x1d\x1d") continue;
      let list = removedBySig.get(sig);
      if (!list) {
        list = [];
        removedBySig.set(sig, list);
      }
      list.push(r);
    }
    for (const r of group) {
      if (!r.added) continue;
      const sig = lineSignature(r);
      if (!sig || sig === "\x1d\x1d") continue;
      const matches = removedBySig.get(sig);
      if (matches && matches.length > 0) {
        const prev = matches.shift()!;
        r.reformatted = true;
        prev.reformatted = true;
        pairs.push([prev, r]);
      }
    }
  }
  return pairs;
}
