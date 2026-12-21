import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname } from "node:path";
import { hook } from "./hook-installer";
import { inject } from "./marker-injector";
export function template(name: string) {
  return readFileSync(
    new URL("../templates/" + name, import.meta.url),
    "utf8",
  ).replaceAll("\r\n", "\n");
}
function install(path: string, name: string, merge = false) {
  const prior = existsSync(path) ? readFileSync(path, "utf8") : "";
  const next = merge ? inject(prior, template(name)) : template(name);
  if (next === prior) return;
  if (!merge && prior) throw Error("Existing file preserved: " + path);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, next);
}
export function init(flags: Set<string>) {
  const use = (flag: string) =>
    !flags.size || flags.has("--all") || flags.has(flag);
  if (use("--skill")) install(".agents/skills/verdictgate/SKILL.md", "SKILL.md");
  if (use("--agents-md"))
    for (const path of ["AGENTS.md", "CLAUDE.md"])
      install(path, "agents-snippet.md", true);
  if (use("--cursor"))
    install(".cursor/rules/verdictgate.mdc", "cursor-rule.mdc");
  if (flags.has("--hook")) hook(template("pre-commit.sh"));
}
