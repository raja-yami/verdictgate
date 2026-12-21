import { stripVTControlCharacters } from "node:util";
export function distill(log: string) {
  const lines = stripVTControlCharacters(log)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^(?:at |>|npm warn)/.test(l));
  const unique = [...new Set(lines)];
  return [
    ...unique.filter((l) => /fail|error|exception|expected/i.test(l)),
    ...unique.filter((l) => !/fail|error|exception|expected/i.test(l)),
  ]
    .join(" ")
    .slice(0, 140);
}
