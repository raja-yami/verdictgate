import { git } from "../git/diff-reader";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
export function hook(script: string) {
  script = script.replaceAll("\r\n", "\n");
  const path = git("rev-parse", "--git-path", "hooks/pre-commit").trim();
  mkdirSync(dirname(path), { recursive: true });
  if (existsSync(path)) {
    if (readFileSync(path, "utf8") !== script)
      throw Error("Existing pre-commit hook preserved");
  } else writeFileSync(path, script, { flag: "wx" });
  chmodSync(path, 0o755);
}
