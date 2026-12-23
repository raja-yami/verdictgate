import {
  readFileSync,
  writeFileSync,
  existsSync,
  chmodSync,
  lstatSync,
  mkdirSync,
  unlinkSync,
  rmdirSync,
} from "node:fs";
import { dirname } from "node:path";
import { hookPaths } from "./hook-installer";
import { inject } from "./marker-injector";
export function template(name: string) {
  return readFileSync(
    new URL(
      (import.meta.url.endsWith("/src/adapters/index.ts")
        ? "../../templates/"
        : "../templates/") + name,
      import.meta.url,
    ),
    "utf8",
  ).replaceAll("\r\n", "\n");
}
type Operation = {
  path: string;
  before?: Buffer;
  mode?: number;
  next: string;
  executable: boolean;
};
export function init(flags: Set<string>, write = writeFileSync) {
  const use = (flag: string) =>
    !flags.size || flags.has("--all") || flags.has(flag);
  const plan: Operation[] = [],
    messages: string[] = [];
  function prepare(
    path: string,
    content: string,
    merge = false,
    executable = false,
  ) {
    const stat = existsSync(path) ? lstatSync(path) : undefined;
    if (stat && !stat.isFile()) throw Error("Expected regular file: " + path);
    const before = stat ? readFileSync(path) : undefined;
    const prior = before?.toString() ?? "";
    let next = content;
    if (merge) {
      try {
        next = inject(prior, content);
      } catch (e) {
        throw Error(path + ": " + String(e));
      }
    } else if (before && prior !== content)
      throw Error("Existing file preserved: " + path);
    const changed =
      !before ||
      next !== prior ||
      (executable &&
        process.platform !== "win32" &&
        (stat!.mode & 0o777) !== 0o755);
    messages.push(
      (!before ? "Created" : changed ? "Updated" : "Up to date") + " " + path,
    );
    if (changed)
      plan.push({ path, before, mode: stat?.mode, next, executable });
  }
  if (use("--skill"))
    prepare(".agents/skills/verdictgate/SKILL.md", template("SKILL.md"));
  if (use("--agents-md"))
    for (const file of ["AGENTS.md", "CLAUDE.md"])
      prepare(file, template("agents-snippet.md"), true);
  if (use("--cursor"))
    prepare(".cursor/rules/verdictgate.mdc", template("cursor-rule.mdc"));
  if (flags.has("--hook")) {
    const { hook, record } = hookPaths();
    prepare(hook, template("pre-commit.sh"), false, true);
    prepare(record, "managed\n");
  }
  const undo: Array<() => void> = [];
  try {
    for (const op of plan) {
      const { path, before, mode, next, executable } = op;
      const dirs: string[] = [];
      for (let dir = dirname(path); !existsSync(dir); dir = dirname(dir))
        dirs.unshift(dir);
      for (const dir of dirs) {
        mkdirSync(dir);
        undo.push(() => rmdirSync(dir));
      }
      if (before) {
        if (!readFileSync(path).equals(before))
          throw Error("File changed: " + path);
        const restore = () => {
          writeFileSync(path, before);
          chmodSync(path, mode!);
        };
        try {
          write(path, next);
        } catch (e) {
          // A short write may have modified the file before failing.
          if (!readFileSync(path).equals(before)) undo.push(restore);
          throw e;
        }
        undo.push(restore);
      } else {
        writeFileSync(path, "", { flag: "wx" });
        undo.push(() => unlinkSync(path));
        write(path, next);
      }
      if (executable) chmodSync(path, 0o755);
    }
  } catch (error) {
    const failures = [];
    for (const restore of undo.reverse())
      try {
        restore();
      } catch (e) {
        failures.push(String(e));
      }
    if (failures.length)
      throw Error(
        String(error) + "; rollback failures: " + failures.join(", "),
      );
    throw error;
  }
  return messages;
}
