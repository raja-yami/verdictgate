import type { Line, Rule, CheatFinding } from "../types";
import { filter } from "./prefilter";
import { skip, assertion } from "./rules/test-integrity";
import { hidden } from "./rules/error-hiding";
import { cast, suppression } from "./rules/type-bypass";
import { mock, debug, todo } from "./rules/prod-hygiene";
import { protectedPath, weakened } from "./rules/anti-tamper";
export const source = /\.(?:[mc]?[jt]sx?|pyi?)$/i;
export function scan(lines: Line[], allow: string[] = []) {
  const results: CheatFinding[] = [];
  const rows = lines.map((l) => ({
    ...l,
    ...filter(l.text, l.file.endsWith(".py")),
  }));
  const replacements = new Set(
    rows
      .filter((l) => l.added && assertion.test(l.code))
      .map((l) => l.file + ":" + l.line),
  );
  for (const [i, r] of rows.entries()) {
    const { file, line, added, text, code, comment } = r;
    const flag = (rule: Rule) => results.push({ file, line, rule });
    if (
      protectedPath.test(file) ||
      (!added && /^(AGENTS|CLAUDE)\.md$/.test(file) && /verdictgate/i.test(text))
    ) {
      flag("VERDICTGATE_TAMPERED");
      continue;
    }
    if (
      allow.some((p) =>
        p.endsWith("/**") ? file.startsWith(p.slice(0, -2)) : file === p,
      )
    )
      continue;
    if (weakened(file, text, added)) flag("CONFIG_WEAKENED");
    if (!source.test(file)) continue;
    if (!added) {
      if (assertion.test(code) && !replacements.has(file + ":" + line))
        flag("ASSERTION_REMOVED");
      continue;
    }
    if (skip.test(code)) flag("TEST_SKIPPED");
    if (/\b(catch|except)\b/.test(code)) {
      let block = code;
      for (let j = i + 1; j < Math.min(i + 6, rows.length); j++) {
        const n = rows[j];
        if (!n.added || n.file !== file || n.line !== line + j - i) break;
        block += " " + n.code;
      }
      if (hidden.test(block)) flag("EMPTY_CATCH");
    }
    if (suppression.test(comment) || cast.test(code)) flag("TYPE_SUPPRESSION");
    if (
      !/(^|[./_-])(?:tests?|spec|fixtures?|__tests__|mocks?)([./_-]|$)/i.test(
        file,
      ) &&
      mock.test(code)
    )
      flag("HARDCODED_MOCK_IN_PROD");
    if (todo.test(comment)) flag("TODO_ADDED");
    if (debug.test(code)) flag("CONSOLE_DEBUG_LEFT");
  }
  return results;
}
