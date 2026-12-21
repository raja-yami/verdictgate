import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { parse } from "./hunk-parser";
export function git(...args: string[]) {
  return execFileSync("git", ["-c", "core.quotePath=false", ...args], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}
export function changes() {
  const args = [
    "-U0",
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--src-prefix=a/",
    "--dst-prefix=b/",
  ];
  const sets = [
    parse(git("diff", "--cached", ...args)),
    parse(git("diff", ...args)),
  ];
  for (const file of git(
    "ls-files",
    "--others",
    "--exclude-standard",
    "-z",
  ).split("\0")) {
    if (!file || !lstatSync(file).isFile()) continue;
    const data = readFileSync(file);
    if (data.includes(0)) continue;
    sets.push(
      data
        .toString()
        .split(/\r?\n/)
        .map((text, i) => ({ text, file, line: i + 1, added: true })),
    );
  }
  return sets;
}
