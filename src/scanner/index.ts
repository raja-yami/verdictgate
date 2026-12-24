import type { Line, Rule, CheatFinding, Waiver } from "../types";
import { analyze } from "./rules/assertions";
import { lexer } from "./prefilter";
import { skip, assertion } from "./rules/test-integrity";
import { hidden } from "./rules/error-hiding";
import { cast, classifySuppression } from "./rules/type-bypass";
import { mock, debug, todo } from "./rules/prod-hygiene";
import {
  registry,
  source,
  protectedPath,
  configuration,
  nonWaivableRules,
} from "./registry";
import { weakened } from "./rules/anti-tamper";
import { matchGlob } from "./glob";

export function applyWaivers(
  findings: CheatFinding[],
  waivers: Waiver[] = [],
  todayUtc = new Date().toISOString().slice(0, 10),
): CheatFinding[] {
  if (!waivers.length) return findings;
  const active: Waiver[] = [];
  const expired: CheatFinding[] = [];
  for (const w of waivers) {
    if (w.expiresOn && w.expiresOn < todayUtc) {
      expired.push({
        file: w.path,
        line: 1,
        rule: "WAIVER_EXPIRED",
        severity: "warn",
        message: `Waiver for ${w.rule} expired on ${w.expiresOn}`,
      });
    } else {
      active.push(w);
    }
  }
  const mapped = findings.map((f) => {
    if (f.severity === "waived" || nonWaivableRules.has(f.rule)) return f;
    const match = active.find(
      (w) => w.rule === f.rule && matchGlob(w.path, f.file),
    );
    if (!match) return f;
    return {
      ...f,
      originalSeverity: f.originalSeverity ?? f.severity,
      severity: "waived" as const,
      waiverReason: match.reason,
    };
  });
  return [...mapped, ...expired];
}

export function scan(
  lines: Line[],
  allow: string[] = [],
  allowedLintDisables: string[] = [],
) {
  const results: CheatFinding[] = [];
  const filters = new Map<string, ReturnType<typeof lexer>>();
  const rows = lines.map((l) => {
    const key = l.file + ":" + l.added;
    if (!filters.has(key)) filters.set(key, lexer(/\.pyi?$/.test(l.file)));
    return { ...filters.get(key)!(l.text), ...l };
  });
  // Strings were replaced by the lexer, so only code semicolons split statements.
  const statements = rows.flatMap((r) => {
    if (
      !source.test(r.file) ||
      !r.code.includes(";") ||
      !assertion.test(r.code)
    )
      return [r];
    let offset = 0;
    return r.code.split(";").map((code, index) => {
      const start = offset;
      offset += (code.match(/""/g) ?? []).length;
      return {
        ...r,
        code,
        comment: index ? "" : r.comment,
        removedCase: !index && r.removedCase,
        literals: r.literals.slice(start, offset),
      };
    });
  });
  const checks = analyze(
    statements.filter((r) => source.test(r.file) && assertion.test(r.code)),
  );
  let replacements = statements.filter(
    (r) => r.added && source.test(r.file) && assertion.test(r.code),
  ).length;
  const configs = rows.filter((r) => configuration.test(r.file));
  const plus = configs
    .filter((r) => r.added)
    .map((r) => r.text)
    .join("");
  const minus = configs
    .filter((r) => !r.added)
    .map((r) => r.text)
    .join("");
  for (const [i, r] of statements.entries()) {
    const { file, line, added, text, code, comment } = r;
    const flag = (rule: Rule) => {
      const def = registry[rule];
      if (def.scope.test(file))
        results.push({ file, line, rule, severity: def.severity });
    };
    if (
      protectedPath.test(file) ||
      r.managed ||
      (/^(AGENTS|CLAUDE)\.md$/.test(file) &&
        /<!-- verdictgate:(start|end) -->/.test(text))
    ) {
      flag("VERDICTGATE_TAMPERED");
      if (r.weakened) flag("CONFIG_WEAKENED");
      continue;
    }
    if (allow.some((p) => matchGlob(p, file))) continue;
    if (r.weakened ?? weakened(file, text, added, added ? minus : plus))
      flag("CONFIG_WEAKENED");
    if (!source.test(file)) continue;
    if (!added) {
      if ((assertion.test(code) && replacements-- <= 0) || r.removedCase)
        flag("ASSERTION_REMOVED");
      continue;
    }
    const hits = checks.get(r) ?? [];
    for (const check of hits)
      results.push({
        file,
        line,
        ...check,
        severity: registry[check.rule].severity,
      });
    if (/\bif\s*\(\s*(?:false|0)\s*\)\s*\{?/.test(code)) {
      let block = code;
      for (
        let j = i + 1;
        j < Math.min(i + 8, statements.length) && !block.includes("}");
        j++
      ) {
        const n = statements[j];
        if (!n.added || n.file !== file || n.line > line + j - i) break;
        block += " " + n.code;
      }
      if (assertion.test(block.split("}")[0]) && !hits.length)
        flag("TRIVIAL_ASSERTION");
    }
    if (skip.test(code)) flag("TEST_SKIPPED");
    if (/\b(catch|except)\b/.test(code)) {
      let block = code;
      for (let j = i + 1; j < Math.min(i + 6, statements.length); j++) {
        const n = statements[j];
        if (!n.added || n.file !== file || n.line !== line + j - i) break;
        block += " " + n.code;
      }
      if (hidden.test(block)) flag("EMPTY_CATCH");
    }
    const supRule = classifySuppression(comment, allowedLintDisables);
    if (supRule) flag(supRule);
    else if (cast.test(code)) flag("TYPE_SUPPRESSION");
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
