import { redact } from "./redact";
import { stripVTControlCharacters } from "node:util";
export function failureIds(log: string) {
  const ids = (re: RegExp) => [
    ...new Set(
      Array.from(
        redact(stripVTControlCharacters(log)).matchAll(re),
        (m) => m[1],
      ),
    ),
  ];
  return {
    failedTestIds: ids(/^\s*(?:FAIL:|FAILED(?![ \t]+\()|✖|×|FAIL)\s+(\S+)/gm),
    errorTestIds: ids(/^\s*ERROR:\s+(\S+)/gm),
  };
}
export function distill(log: string) {
  const lines = redact(stripVTControlCharacters(log))
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^(?:at |>|npm warn)/.test(l));
  const ids = failureIds(log);
  const failures = [...ids.failedTestIds, ...ids.errorTestIds];
  if (failures.length) return ("Failed: " + failures.join(", ")).slice(0, 140);
  const unique = [...new Set(lines)];
  return [
    ...unique.filter((l) => /^AssertionError/.test(l)),
    ...unique.filter((l) => /fail|error|exception|expected/i.test(l)),
    ...unique.filter((l) => !/fail|error|exception|expected/i.test(l)),
  ]
    .join(" ")
    .slice(0, 140);
}
