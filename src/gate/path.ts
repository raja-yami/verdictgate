import { realpathSync, lstatSync } from "node:fs";
import { isAbsolute, dirname, relative, resolve } from "node:path";
import { isSafeRelativePath } from "../config";
export function contained(root: string, cwd: string, name: string) {
  if (!isSafeRelativePath(name)) throw Error("Unsafe relative path");
  const target = resolve(cwd, name);
  let parent = target;
  while (!lstatSync(parent, { throwIfNoEntry: false })) {
    const next = dirname(parent);
    if (next === parent) throw Error("Missing repository root");
    parent = next;
  }
  const diff = relative(realpathSync(root), realpathSync(parent));
  if (isAbsolute(diff) || diff === ".." || /^\.\.[\\/]/.test(diff))
    throw Error("Path escapes repository root: " + name);
  return target;
}
