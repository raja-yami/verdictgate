import { git } from "../git/diff-reader";
import { existsSync, readFileSync, statSync } from "node:fs";
export function hookPaths() {
  const [hook, record] = git(
    "rev-parse", "--git-path", "hooks/pre-commit", "--git-path", "verdictgate-hook",
  ).trimEnd().split(/\r?\n/);
  return { hook, record };
}
export function hookChanged(expected: string) {
  const { hook, record } = hookPaths();
  if (!existsSync(hook)) return existsSync(record);
  if (statSync(hook).size > 1048576) return true;
  const data = readFileSync(hook, "utf8");
  return (
    (existsSync(record) || data.includes("# verdictgate pre-commit")) &&
    (data !== expected ||
      (process.platform !== "win32" && !(statSync(hook).mode & 0o111)))
  );
}
