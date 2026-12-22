import type { Line } from "../types";
function path(header: string) {
  const name = header.slice(4).split("\t")[0];
  return (name.startsWith('"') ? JSON.parse(name) : name)
    .replaceAll("\\", "/")
    .replace(/^[ab]\//, "");
}
export function parse(diff: string): Line[] {
  const lines: Line[] = [];
  let from = "",
    to = "",
    old = 0,
    next = 0,
    group = 0,
    hunk = false;
  for (const row of diff.split(/\r?\n/)) {
    if (row.startsWith("diff --git ")) {
      hunk = false;
      continue;
    }
    if (!hunk && row.startsWith("--- ")) from = path(row);
    if (!hunk && row.startsWith("+++ ")) to = path(row);
    const m = row.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)/);
    if (m) {
      old = +m[1];
      next = +m[2];
      group++;
      hunk = true;
      continue;
    }
    if (!hunk) continue;
    if (row.startsWith(" ")) {
      old++;
      next++;
    }
    if (row.startsWith("+") || row.startsWith("-")) {
      const added = row[0] === "+";
      lines.push({
        file: added ? to : from,
        line: added ? next++ : old++,
        ...(group > 1 ? { pair: String(group) } : {}),
        added,
        text: row.slice(1),
      });
    }
  }
  return lines;
}
