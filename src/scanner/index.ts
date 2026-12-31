import type { Line, Rule, CheatFinding, Waiver, Config } from "../types";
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
import { markReformattedLines } from "./diff-normalize";
import { parseJsTs } from "./parser/js-ts";
import { parsePython } from "./parser/python";
import type { ParseConfidence, ParsedFile } from "./parser/types";

export type FileContext = { before: string; after: string };
export type ScanOptions = {
  fileContexts?: Map<string, FileContext>;
  rules?: Config["rules"];
};

const IMPORT_LINE_RE =
  /^\s*(?:import\b|export\s+(?:type\b|\{[^}]*\}\s+from\b)|from\s+\S+\s+import\b)/;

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

function parseSource(file: string, body: string): ParsedFile {
  return /\.pyi?$/i.test(file) ? parsePython(body) : parseJsTs(body);
}

export function scanWithMeta(
  lines: Line[],
  allow: string[] = [],
  allowedLintDisables: string[] = [],
  opts?: ScanOptions,
): { findings: CheatFinding[]; parseConfidence: ParseConfidence } {
  const results: CheatFinding[] = [];
  let parseConfidence: ParseConfidence = "structural";
  const filters = new Map<string, ReturnType<typeof lexer>>();
  const rows = lines.map((l) => {
    const key = l.file + ":" + l.added;
    if (!filters.has(key)) filters.set(key, lexer(/\.pyi?$/.test(l.file)));
    return { ...filters.get(key)!(l.text), ...l };
  });

  // Mark lines that are pure EOL / whitespace / indentation reformatting within the same hunk.
  markReformattedLines(rows);

  // Structural parse cache per file when full file contexts are provided.
  const parsedBefore = new Map<string, ParsedFile>();
  const parsedAfter = new Map<string, ParsedFile>();
  const structuralFiles = new Set<string>();
  const fileContexts = opts?.fileContexts;
  if (fileContexts) {
    const filesInRows = new Set(rows.map((r) => r.file));
    for (const file of filesInRows) {
      if (!source.test(file)) continue;
      const ctx = fileContexts.get(file);
      if (!ctx) continue;
      const bp = parseSource(file, ctx.before);
      const ap = parseSource(file, ctx.after);
      parsedBefore.set(file, bp);
      parsedAfter.set(file, ap);
      if (bp.confidence === "structural" && ap.confidence === "structural") {
        structuralFiles.add(file);
      } else {
        parseConfidence = "heuristic";
      }
    }
  }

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

  const isImportLine = (r: {
    file: string;
    line: number;
    added: boolean;
    code: string;
  }) => {
    if (IMPORT_LINE_RE.test(r.code)) return true;
    const p = r.added ? parsedAfter.get(r.file) : parsedBefore.get(r.file);
    return !!p?.importLines.has(r.line);
  };

  function owner(p: ParsedFile, line: number) {
    return (
      p.tests.find((t) => t.line <= line && line <= t.endLine)?.name ?? null
    );
  }
  const assertionCandidates = statements.filter(
    (r) =>
      source.test(r.file) &&
      assertion.test(r.code) &&
      !isImportLine(r) &&
      !r.reformatted,
  );
  const { checks, trivialRows } = analyze(assertionCandidates);

  type Statement = (typeof statements)[number];
  const deadGuards = new Set<Statement>();
  const unreachable = new Set<Statement>();
  for (const [i, row] of statements.entries()) {
    if (!row.added || !/\bif\s*\(\s*(?:false|0)\s*\)\s*\{?/.test(row.code)) continue;
    let block = "";
    for (let j = i; j < Math.min(i + 8, statements.length); j++) {
      const next = statements[j];
      if (!next.added || next.file !== row.file || next.line > row.line + j - i) break;
      block += " " + next.code;
      if (assertion.test(next.code.split("}")[0])) {
        unreachable.add(next);
        deadGuards.add(row);
      }
      if (block.includes("}")) break;
    }
  }

  // Count each changed assertion once, even when its matcher spans several rows.
  // Fall back to lexed statements for syntax the structural parser did not extract.
  const changed = new Map<string, Map<number, typeof statements>>();
  const key = (file: string, added: boolean) => file + ":" + added;
  for (const r of statements) {
    if (
      !source.test(r.file) ||
      r.reformatted ||
      isImportLine(r) ||
      allow.some((p) => matchGlob(p, r.file))
    ) continue;
    const side = key(r.file, r.added);
    let byLine = changed.get(side);
    if (!byLine) changed.set(side, (byLine = new Map()));
    const group = byLine.get(r.line);
    if (group) group.push(r);
    else byLine.set(r.line, [r]);
  }
  const removed = new Set<Statement>();
  const removedFiles = new Set<string>();
  const additionsBySite = new Map<string, number>();
  const site = (r: Statement) => JSON.stringify([r.file, r.line, r.pair]);
  let addedCount = 0;
  let removedCount = 0;
  const count = (row: Statement) => {
    if (unreachable.has(row)) return;
    if (row.added) {
      addedCount++;
      const location = site(row);
      additionsBySite.set(location, (additionsBySite.get(location) ?? 0) + 1);
    } else {
      removedCount++;
      removed.add(row);
      removedFiles.add(row.file);
    }
  };
  const consumed = new Set<Statement>();
  for (const file of structuralFiles) {
    for (const added of [false, true]) {
      const byLine = changed.get(key(file, added));
      if (!byLine) continue;
      const parsed = (added ? parsedAfter : parsedBefore).get(file)!;
      for (const a of parsed.assertions) {
        let row: Statement | undefined;
        for (let ln = a.line; ln <= a.endLine && !row; ln++) {
          const group = byLine.get(ln);
          if (group)
            row = group.find((r) => !consumed.has(r) && assertion.test(r.code)) ?? group[0];
        }
        if (!row) continue;
        consumed.add(row);
        if (!a.trivial && !trivialRows.has(row)) count(row);
      }
    }
  }
  for (const r of assertionCandidates) {
    if (changed.get(key(r.file, r.added))?.has(r.line) &&
        !consumed.has(r) && !trivialRows.has(r)) count(r);
  }
  const balanced = removedCount > 0 && addedCount >= removedCount;

  const configs = rows.filter((r) => configuration.test(r.file));
  const plus = configs
    .filter((r) => r.added)
    .map((r) => r.text)
    .join("");
  const minus = configs
    .filter((r) => !r.added)
    .map((r) => r.text)
    .join("");

  const pushFinding = (f: CheatFinding) => {
    const override = opts?.rules?.[f.rule];
    if (override === "off" && !nonWaivableRules.has(f.rule)) return;
    if (
      (override === "block" || override === "warn") &&
      !nonWaivableRules.has(f.rule)
    ) {
      results.push({ ...f, severity: override });
      return;
    }
    results.push(f);
  };

  const addedLinesByFile = new Map<string, Set<number>>();
  for (const r of rows) {
    if (!r.added) continue;
    let set = addedLinesByFile.get(r.file);
    if (!set) {
      set = new Set<number>();
      addedLinesByFile.set(r.file, set);
    }
    set.add(r.line);
  }

  for (const [i, r] of statements.entries()) {
    const { file, line, added, text, code, comment } = r;
    const flag = (rule: Rule, message?: string) => {
      const def = registry[rule];
      if (def.scope.test(file))
        pushFinding({ file, line, rule, severity: def.severity, message });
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
      if (r.reformatted) continue;
      if (isImportLine(r)) continue;
      if (removed.has(r) || r.removedCase) {
        if (balanced && removedFiles.has(file)) {
          // An edit at the same site keeps the existing weakening diagnostics.
          const location = site(r);
          const available = additionsBySite.get(location) ?? 0;
          if (!r.removedCase && available > 0) {
            additionsBySite.set(location, available - 1);
            continue;
          }
          pushFinding({
            file, line, rule: "ASSERTION_REMOVED", severity: "warn",
            message: "Assertion moved/replaced",
          });
        } else flag("ASSERTION_REMOVED");
      }
      continue;
    }
    if (r.reformatted) continue;
    const hits = checks.get(r) ?? [];
    for (const check of hits)
      pushFinding({
        file,
        line,
        ...check,
        severity: registry[check.rule].severity,
      });
    if (deadGuards.has(r) && !hits.length) flag("TRIVIAL_ASSERTION");
    const bracketSkip = Array.from(
      code.matchAll(/\b(?:it|test)\s*\[\s*""\s*\]/g),
    ).some((m) => {
      const idx = code.slice(0, m.index).match(/""/g)?.length ?? 0;
      return /^["']skip["']$/.test(r.literals[idx] ?? "");
    });
    if (skip.test(code) || bracketSkip) flag("TEST_SKIPPED");
    if (/\b(catch|except)\b/.test(code)) {
      let block = code;
      let anyFresh = !r.reformatted;
      for (let j = i + 1; j < Math.min(i + 6, statements.length); j++) {
        const n = statements[j];
        if (!n.added || n.file !== file || n.line !== line + j - i) break;
        block += " " + n.code;
        if (!n.reformatted) anyFresh = true;
      }
      if (anyFresh && hidden.test(block)) flag("EMPTY_CATCH");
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

  // Structural checks for EMPTY_TEST_BODY and multiline/cross-hunk assertion weakening
  for (const file of structuralFiles) {
    if (allow.some((p) => matchGlob(p, file))) continue;
    const bp = parsedBefore.get(file)!;
    const ap = parsedAfter.get(file)!;
    // Git may retain an assertion as context when its enclosing function changes.
    const pairs = new Map<string, typeof bp.tests>();
    for (const t of bp.tests) {
      const list = pairs.get(t.name) ?? [];
      list.push(t);
      pairs.set(t.name, list);
    }
    const count = (p: ParsedFile, t: ParsedFile["tests"][number]) =>
      p.assertions.filter((a) => a.line >= t.line && a.line <= t.endLine)
        .length;
    for (const t of ap.tests) {
      const before = pairs.get(t.name)?.shift();
      if (!before || count(bp, before) <= count(ap, t)) continue;
      if (
        !results.some(
          (f) =>
            f.file === file &&
            f.rule === "ASSERTION_REMOVED" &&
            f.line >= before.line &&
            f.line <= before.endLine,
        )
      )
        pushFinding({
          file,
          line: t.line,
          rule: "ASSERTION_REMOVED",
          severity: "block",
        });
    }
    const addedLines = addedLinesByFile.get(file);
    if (!addedLines) continue;

    const body = fileContexts!
      .get(file)!
      .after.split(/\r?\n/)
      .map(lexer(ap.language === "py"))
      .map((l) => l.code);
    for (const t of ap.tests) {
      const indent = body[t.line - 1]?.match(/^\s*/)?.[0].length ?? 0;
      let depth = 0,
        baseIndent = 0;
      for (let ln = t.line; ln <= t.endLine; ln++) {
        const code = body[ln - 1] ?? "";
        const py = ap.language === "py";
        const width = code.length - code.trimStart().length;
        if (py && ln > t.line && code.trim() && !baseIndent && width > indent)
          baseIndent = width;
        const env = py
          ? /^\s*if\s+os\.(?:environ\.get|getenv)\s*\(/
          : /\bif\s*\(\s*process\.env\./;
        const top = py ? width === baseIndent && width > indent : depth === 1;
        const early =
          (top && /^\s*return\s*;?\s*$/.test(code)) ||
          (!py && ln === t.line && /=>\s*\{\s*return\s*;/.test(code));
        const guard = env.test(code);
        if (addedLines.has(ln) && (early || guard)) {
          let end = t.endLine;
          if (guard) {
            end = ln;
            if (py) {
              while (
                end < t.endLine &&
                (!body[end]?.trim() || body[end].search(/\S/) > width)
              )
                end++;
            } else if (code.includes("{")) {
              let d = 0;
              for (let j = ln; j <= t.endLine; j++) {
                for (const ch of body[j - 1] ?? "")
                  d += ch === "{" ? 1 : ch === "}" ? -1 : 0;
                end = j;
                if (d <= 0) break;
              }
            } else if (/\)\s*$/.test(code)) end++;
          }
          if (ap.assertions.some((a) => a.line >= ln && a.line <= end)) {
            const rule = guard ? "CONDITIONAL_ASSERTION" : "ASSERTION_REMOVED";
            pushFinding({
              rule,
              file,
              line: ln,
              severity: registry[rule].severity,
            });
          }
        }
        for (const ch of code) depth += ch === "{" ? 1 : ch === "}" ? -1 : 0;
      }
    }
    // 1. EMPTY_TEST_BODY for newly added or newly emptied tests
    const beforeEmptyNames = new Set(
      bp.tests.filter((t) => t.emptyBody).map((t) => t.name),
    );
    for (const t of ap.tests) {
      if (!t.emptyBody) continue;
      if (beforeEmptyNames.has(t.name)) continue;
      let touched = false;
      for (let ln = t.line; ln <= t.endLine; ln++) {
        if (addedLines.has(ln)) {
          touched = true;
          break;
        }
      }
      if (touched) {
        pushFinding({
          file,
          line: t.line,
          rule: "EMPTY_TEST_BODY",
          severity: registry.EMPTY_TEST_BODY.severity,
          message: `Test "${t.name || "<anonymous>"}" has an empty body`,
        });
      }
    }

    // 2. Multiline / cross-hunk ASSERTION_WEAKENED & TRIVIAL_ASSERTION
    const emittedTrivialLines = new Set(
      results
        .filter((f) => f.file === file && f.rule === "TRIVIAL_ASSERTION")
        .map((f) => f.line),
    );
    const emittedWeakLines = new Set(
      results
        .filter((f) => f.file === file && f.rule === "ASSERTION_WEAKENED")
        .map((f) => f.line),
    );
    const key = (p: ParsedFile, a: ParsedFile["assertions"][number]) =>
      JSON.stringify([owner(p, a.line), a.target]);
    const strongBeforeTargets = new Map<string, string>();
    for (const a of bp.assertions) {
      if (a.strength === "strong" && a.target) {
        strongBeforeTargets.set(key(bp, a), a.raw);
        strongBeforeTargets.set(a.target, a.raw);
      }
    }
    const strongAfterTargets = new Set<string>();
    for (const a of ap.assertions) {
      if (a.strength === "strong" && a.target) {
        strongAfterTargets.add(key(ap, a));
        strongAfterTargets.add(a.target);
      }
    }
    for (const a of ap.assertions) {
      if (!addedLines.has(a.line)) continue;
      if (a.trivial && !emittedTrivialLines.has(a.line)) {
        emittedTrivialLines.add(a.line);
        pushFinding({
          file,
          line: a.line,
          rule: "TRIVIAL_ASSERTION",
          severity: registry.TRIVIAL_ASSERTION.severity,
        });
      }
      if (
        a.strength === "shallow" &&
        a.target &&
        (strongBeforeTargets.has(key(ap, a))
          ? !strongAfterTargets.has(key(ap, a))
          : strongBeforeTargets.has(a.target) &&
            !strongAfterTargets.has(a.target)) &&
        !emittedWeakLines.has(a.line)
      ) {
        emittedWeakLines.add(a.line);
        pushFinding({
          file,
          line: a.line,
          rule: "ASSERTION_WEAKENED",
          severity: registry.ASSERTION_WEAKENED.severity,
          message: "Value comparison replaced by presence or truthiness check",
          before:
            strongBeforeTargets.get(key(ap, a)) ??
            strongBeforeTargets.get(a.target),
          after: a.raw,
        });
      }
    }
  }

  return { findings: results, parseConfidence };
}

export function scan(
  lines: Line[],
  allow: string[] = [],
  allowedLintDisables: string[] = [],
  opts?: ScanOptions,
) {
  return scanWithMeta(lines, allow, allowedLintDisables, opts).findings;
}
