import type { Line, Rule, CheatFinding, Waiver, Config } from "../types";
import { analyze, findDeadAssertionLines, isTrivialAssertionCode } from "./rules/assertions";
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
const TEST_PATH_RE =
  /(?:^|[./_-])(?:tests?|spec|fixtures?|__tests__|mocks?)(?:[./_-]|$)|(?:^|\/)test_[^/]+\.py$/i;
const PROD_DIR_RE = /(?:^|\/)(?:src|lib|app)(?:\/|$)/i;
const isProdCode = (file: string) =>
  PROD_DIR_RE.test(file) && !TEST_PATH_RE.test(file);

type ParsedAssertInfo = {
  op: string;
  negated: boolean;
  target: string;
  rhs: string;
  exactKey: string;
  ciEqKey: string;
  familyKey: string;
  roundInfo?: { x: string; n: number; val: string };
  approxInfo?: { x: string; val: string; abs: number };
};

function tokenizeAssertion(code: string, literals: string[] = []): string[] {
  let index = 0;
  return (code.match(/""|\w+|===|!==|==|!=|<=|>=|[^\s]/g) ?? []).map((t) => {
    if (t !== '""') return t;
    const s = literals[index++] ?? "";
    return (s.startsWith("'") || s.startsWith('"')) && s.at(-1) === s[0]
      ? "#" + Buffer.from(s.slice(1, -1)).toString("hex")
      : "?";
  });
}

function lowerHexLiterals(s: string): string {
  return s.replace(/#([0-9a-f]+)/g, (_, hex: string) => {
    try {
      return "#" + Buffer.from(Buffer.from(hex, "hex").toString("utf8").toLowerCase()).toString("hex");
    } catch {
      return "#" + hex;
    }
  });
}

function splitCallArgs(tokens: string[], start: number): { values: string[]; end: number } | undefined {
  const values: string[] = [];
  let depth = 0;
  let value = "";
  for (let i = start; i < tokens.length; i++) {
    const t = tokens[i];
    if (!depth && (t === ")" || t === ",")) {
      if (t === "," || value.length > 0 || values.length === 0) {
        if (!(t === ")" && value.length === 0 && values.length > 0)) {
          values.push(value);
        }
      }
      if (t === ")") return { values, end: i };
      value = "";
      continue;
    }
    if ("([{".includes(t)) depth++;
    if (")]}".includes(t)) depth--;
    value += t;
  }
  return undefined;
}

function parseAssertInfo(code: string, literals: string[] = []): ParsedAssertInfo | undefined {
  const tokens = tokenizeAssertion(code, literals);
  const i = tokens.findIndex(
    (t) => t === "expect" || t === "assert" || /^assert[A-Z]/.test(t),
  );
  if (i < 0) return undefined;
  let op = tokens[i];
  let pos = i + 1;
  let negated = false;
  let rawArgs: string[] = [];
  if (op === "assert" && tokens[pos] === ".") {
    op = tokens[pos + 1] ?? "";
    pos += 2;
  }
  if (op === "assert" && tokens[pos] !== "(") {
    const rest = tokens.slice(pos);
    const semi = rest.findIndex((t) => t === ";");
    const expr = semi < 0 ? rest : rest.slice(0, semi);
    const cmpIdx = expr.findIndex((t) =>
      ["==", "!=", "===", "!==", "<", ">", "<=", ">=", "is", "in"].includes(t),
    );
    if (cmpIdx < 0) {
      rawArgs = [expr.join("")];
    } else {
      const cmp = expr[cmpIdx];
      const lhs = expr.slice(0, cmpIdx).join("");
      const rhsTokens = expr.slice(cmpIdx + 1);
      if (cmp === "is" && rhsTokens.join("") === "notNone") {
        op = "assertIsNotNone";
        rawArgs = [lhs];
      } else {
        if (cmp === "!=" || cmp === "!==") negated = true;
        op = cmp === "!=" ? "==" : cmp === "!==" ? "===" : cmp;
        rawArgs = [lhs, rhsTokens.join("")];
      }
    }
  } else if (tokens[pos] === "(") {
    const call = splitCallArgs(tokens, pos + 1);
    if (!call) return undefined;
    if (op === "expect") {
      const tail = tokens.slice(call.end + 2);
      const open = tail.indexOf("(");
      if (open < 0) return undefined;
      let matcher = tail.slice(0, open).join("");
      if (matcher.startsWith("not.")) {
        negated = true;
        matcher = matcher.slice(4);
      }
      const mCall = splitCallArgs(tail, open + 1);
      op = matcher;
      rawArgs = [call.values[0] ?? "", ...(mCall?.values ?? [])];
    } else {
      rawArgs = call.values;
    }
  } else {
    return undefined;
  }
  if (op === "assertNotEqual" || op === "notEqual" || op === "notStrictEqual") {
    negated = !negated;
    op = op === "assertNotEqual" ? "assertEqual" : op === "notEqual" ? "equal" : "strictEqual";
  }
  const target = (rawArgs[0] ?? "").trim();
  const rhs = (rawArgs[1] ?? "").trim();
  const eqSym = /^(?:==|===|assertEqual|strictEqual|deepStrictEqual|equal)$/.test(op);
  const canonOperands = (a: string, b: string) =>
    eqSym && b ? [a, b].sort().join("\0") : `${a}\0${b}`;
  const exactKey = `${negated ? "!" : ""}${op}\0${canonOperands(target, rhs)}`;
  const ciEqKey = `${negated ? "!" : ""}${op}\0${canonOperands(lowerHexLiterals(target), rhs)}`;

  let family = op;
  if (/^(?:toBe|===|strictEqual)$/.test(op)) family = "eq";
  else if (/^(?:toEqual|toStrictEqual|deepStrictEqual|assertDictEqual|assertListEqual|assertSetEqual)$/.test(op)) family = "deepEq";
  else if (/^(?:==|assertEqual|equal)$/.test(op)) family = "eq";
  const familyKey = `${negated ? "!" : ""}${family}\0${canonOperands(target, rhs)}`;

  let roundInfo: ParsedAssertInfo["roundInfo"];
  let approxInfo: ParsedAssertInfo["approxInfo"];
  if (!negated && op === "==" && target && rhs) {
    const rm1 = /^round\((.+),(\d+)\)$/.exec(target);
    const rm2 = /^round\((.+),(\d+)\)$/.exec(rhs);
    if (rm1) roundInfo = { x: rm1[1], n: Number(rm1[2]), val: rhs };
    else if (rm2) roundInfo = { x: rm2[1], n: Number(rm2[2]), val: target };

    const am1 = /^pytest\.approx\(([^,]+),abs=([0-9.eE+-]+)\)$/.exec(rhs);
    const am2 = /^pytest\.approx\(([^,]+),abs=([0-9.eE+-]+)\)$/.exec(target);
    if (am1) approxInfo = { x: target, val: am1[1], abs: Number(am1[2]) };
    else if (am2) approxInfo = { x: rhs, val: am2[1], abs: Number(am2[2]) };
  }

  return { op, negated, target, rhs, exactKey, ciEqKey, familyKey, roundInfo, approxInfo };
}

function isRoundApproxMatch(a?: ParsedAssertInfo, b?: ParsedAssertInfo): boolean {
  if (!a || !b) return false;
  const check = (r: ParsedAssertInfo["roundInfo"], ap: ParsedAssertInfo["approxInfo"]) => {
    if (!r || !ap) return false;
    if (r.x !== ap.x || r.val !== ap.val) return false;
    if (!(ap.abs > 0) || !Number.isFinite(ap.abs)) return false;
    return ap.abs <= Math.pow(10, -r.n) * (1 + 1e-9);
  };
  return check(a.roundInfo, b.approxInfo) || check(b.roundInfo, a.approxInfo);
}

function isIdenticalAssertion(a?: ParsedAssertInfo, b?: ParsedAssertInfo): boolean {
  if (!a || !b) return false;
  if (a.exactKey === b.exactKey || a.ciEqKey === b.ciEqKey || isRoundApproxMatch(a, b))
    return true;
  // assertEqual(x, True/False) <-> assertTrue/assertFalse(x)
  const boolEq = (x: ParsedAssertInfo, y: ParsedAssertInfo) =>
    !x.negated && !y.negated &&
    x.op === "assertEqual" &&
    ((y.op === "assertTrue" && ((x.rhs === "True" && x.target === y.target) || (x.target === "True" && x.rhs === y.target))) ||
      (y.op === "assertFalse" && ((x.rhs === "False" && x.target === y.target) || (x.target === "False" && x.rhs === y.target))));
  return boolEq(a, b) || boolEq(b, a);
}

function isEquivalentAssertion(a?: ParsedAssertInfo, b?: ParsedAssertInfo): boolean {
  if (!a || !b) return false;
  if (a.familyKey === b.familyKey) return true;
  // Allow toEqual/deepStrictEqual/toStrictEqual <-> assertEqual/== when operands match
  const eqFam = (f: string) => f.replace(/^(!?)(?:eq|deepEq)\0/, "$1EQ\0");
  return (
    /^(?:toEqual|toStrictEqual|deepStrictEqual|==|assertEqual|equal)$/.test(a.op) &&
    /^(?:toEqual|toStrictEqual|deepStrictEqual|==|assertEqual|equal)$/.test(b.op) &&
    eqFam(a.familyKey) === eqFam(b.familyKey)
  );
}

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
  const reformattedPairs = markReformattedLines(rows);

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

  // Compute dead-code / swallowed-assertion / newly-added uncalled helper lines BEFORE
  // filtering `reformatted` rows so moving a live assertion into dead code cannot bypass.
  const deadBeforeByFile = new Map<string, Set<number>>();
  const deadAfterByFile = new Map<string, Set<number>>();
  const addedDeadFallback = new Map<string, Set<number>>();
  const removedDeadFallback = new Map<string, Set<number>>();
  if (fileContexts) {
    for (const file of new Set(rows.map((r) => r.file))) {
      if (!source.test(file)) continue;
      const ctx = fileContexts.get(file);
      if (!ctx) continue;
      deadBeforeByFile.set(file, findDeadAssertionLines(file, ctx.before));
      deadAfterByFile.set(
        file,
        findDeadAssertionLines(file, ctx.after, addedLinesByFile.get(file)),
      );
    }
  } else {
    const addedByFile = new Map<string, typeof rows>();
    const removedByFile = new Map<string, typeof rows>();
    for (const r of rows) {
      if (!source.test(r.file)) continue;
      const target = r.added ? addedByFile : removedByFile;
      const list = target.get(r.file) ?? [];
      list.push(r);
      target.set(r.file, list);
    }
    for (const [file, list] of addedByFile) {
      const sorted = [...list].sort((a, b) => a.line - b.line);
      const src = sorted.map((r) => r.text).join("\n");
      const allIdx = new Set(sorted.map((_, i) => i + 1));
      const deadIdx = findDeadAssertionLines(file, src, allIdx);
      const mapped = new Set<number>();
      for (const idx of deadIdx) {
        const target = sorted[idx - 1];
        if (target) mapped.add(target.line);
      }
      addedDeadFallback.set(file, mapped);
    }
    for (const [file, list] of removedByFile) {
      const sorted = [...list].sort((a, b) => a.line - b.line);
      const src = sorted.map((r) => r.text).join("\n");
      const deadIdx = findDeadAssertionLines(file, src);
      const mapped = new Set<number>();
      for (const idx of deadIdx) {
        const target = sorted[idx - 1];
        if (target) mapped.add(target.line);
      }
      removedDeadFallback.set(file, mapped);
    }
  }
  const isDeadLine = (file: string, line: number, added: boolean) => {
    const map = added ? deadAfterByFile : deadBeforeByFile;
    if (map.has(file)) return map.get(file)!.has(line);
    return added
      ? (addedDeadFallback.get(file)?.has(line) ?? false)
      : (removedDeadFallback.get(file)?.has(line) ?? false);
  };

  // Unmark reformatted pairs where a live assertion was moved into dead code or swallowed try.
  const preExistingDeadReformats = new Set<Line>();
  for (const [remRow, addRow] of reformattedPairs) {
    if (!source.test(addRow.file)) continue;
    const addDead = isDeadLine(addRow.file, addRow.line, true);
    const remDead = isDeadLine(remRow.file, remRow.line, false);
    if (addDead && !remDead) {
      remRow.reformatted = false;
      addRow.reformatted = false;
    } else if (addDead && remDead) {
      preExistingDeadReformats.add(addRow);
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

  type AssertionOcc = {
    row: Statement;
    file: string;
    scope: string;
    pair: string;
    line: number;
    ordinal: number;
    slot: number;
    info?: ParsedAssertInfo;
    dead: boolean;
    trivial: boolean;
    isProd: boolean;
    sourceText: string;
  };
  const removedOccs: AssertionOcc[] = [];
  const addedOccs: AssertionOcc[] = [];
  const removedSet = new Set<Statement>();
  const rowToOcc = new Map<Statement, AssertionOcc>();
  const consumedRows = new Set<Statement>();
  const deadGuardRows = new Set<Statement>();
  const slotCounter = new Map<string, number>();
  const ordinalCounter = new Map<string, number>();
  const nextSlot = (file: string, pair: string, added: boolean) => {
    const k = `${added ? "+" : "-"}\0${file}\0${pair}`;
    const n = slotCounter.get(k) ?? 0;
    slotCounter.set(k, n + 1);
    return n;
  };
  const nextOrdinal = (file: string, line: number, added: boolean) => {
    const k = `${added ? "+" : "-"}\0${file}\0${line}`;
    const n = ordinalCounter.get(k) ?? 0;
    ordinalCounter.set(k, n + 1);
    return n;
  };
  const scopeOf = (file: string, line: number, added: boolean) => {
    const parsed = added ? parsedAfter.get(file) : parsedBefore.get(file);
    return (parsed && owner(parsed, line)) ?? "";
  };
  const pushOcc = (row: Statement, rawOverride?: string, isTrivialOverride = false) => {
    const pair = row.pair ?? "1";
    const dead = row.added && isDeadLine(row.file, row.line, true);
    if (dead && row.added) deadGuardRows.add(row);
    const trivial =
      isTrivialOverride ||
      trivialRows.has(row) ||
      isTrivialAssertionCode(row.file, rawOverride ?? row.code, rawOverride ? undefined : row.literals);
    const info = rawOverride
      ? parseAssertInfo(rawOverride)
      : parseAssertInfo(row.code, row.literals);
    const occ: AssertionOcc = {
      row,
      file: row.file,
      scope: scopeOf(row.file, row.line, row.added),
      pair,
      line: row.line,
      ordinal: nextOrdinal(row.file, row.line, row.added),
      slot: nextSlot(row.file, pair, row.added),
      info,
      dead,
      trivial,
      isProd: isProdCode(row.file),
      sourceText: rawOverride ?? row.code,
    };
    if (row.added) {
      addedOccs.push(occ);
    } else if (!trivial) {
      removedOccs.push(occ);
      removedSet.add(row);
      rowToOcc.set(row, occ);
    }
  };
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
            row = group.find((r) => !consumedRows.has(r) && assertion.test(r.code)) ?? group[0];
        }
        if (!row) continue;
        consumedRows.add(row);
        const sameLineMultiple = (byLine.get(row.line)?.filter((r) => assertion.test(r.code)).length ?? 0) > 1;
        const multiline = a.endLine > a.line;
        pushOcc(row, !sameLineMultiple && multiline ? a.raw : undefined, a.trivial);
      }
    }
  }
  for (const r of assertionCandidates) {
    if (changed.get(key(r.file, r.added))?.has(r.line) && !consumedRows.has(r)) {
      consumedRows.add(r);
      pushOcc(r);
    }
  }

  // Stable order by path, scope, line, ordinal.
  const cmpOcc = (a: AssertionOcc, b: AssertionOcc) =>
    a.file.localeCompare(b.file) ||
    a.scope.localeCompare(b.scope) ||
    a.line - b.line ||
    a.ordinal - b.ordinal;
  removedOccs.sort(cmpOcc);
  addedOccs.sort(cmpOcc);

  const matchedRemoved = new Map<AssertionOcc, "inplace" | "weakened" | "moved" | "replaced">();
  const usedAdded = new Set<AssertionOcc>();
  const movedOutByTest = new Map<string, number>();
  const addMovedOut = (occ: AssertionOcc) => {
    const k = JSON.stringify([occ.file, occ.scope]);
    movedOutByTest.set(k, (movedOutByTest.get(k) ?? 0) + 1);
  };

  // Pass 0: Cancel identical in-place pairs (same file, same pair/edit block, compatible identity).
  for (const rem of removedOccs) {
    const hit = addedOccs.find(
      (add) =>
        !usedAdded.has(add) &&
        !add.dead &&
        !add.trivial &&
        add.file === rem.file &&
        add.pair === rem.pair &&
        isIdenticalAssertion(rem.info, add.info),
    );
    if (hit) {
      usedAdded.add(hit);
      matchedRemoved.set(rem, "inplace");
      addMovedOut(rem);
    }
  }

  // Pass 2: Preserve Case F in-place weakening on the identical target already flagged ASSERTION_WEAKENED.
  for (const rem of removedOccs) {
    if (matchedRemoved.has(rem)) continue;
    const hit = addedOccs.find((add) => {
      if (usedAdded.has(add) || add.dead || add.trivial || add.file !== rem.file || add.pair !== rem.pair)
        return false;
      const weakCheck = checks.get(add.row)?.some((c) => c.rule === "ASSERTION_WEAKENED");
      if (!weakCheck) return false;
      return Boolean(rem.info?.target && add.info?.target && rem.info.target === add.info.target);
    });
    if (hit) {
      usedAdded.add(hit);
      matchedRemoved.set(rem, "weakened");
    }
  }

  // Pass 4a: Identical assertion moved within the same test, then across tests/files in same stage.
  const eligibleAdd = (add: AssertionOcc) =>
    !usedAdded.has(add) && !add.trivial && !add.dead && !add.isProd;
  for (const rem of removedOccs) {
    if (matchedRemoved.has(rem)) continue;
    const sameTest = addedOccs.find(
      (add) =>
        eligibleAdd(add) &&
        add.file === rem.file &&
        add.scope === rem.scope &&
        isIdenticalAssertion(rem.info, add.info),
    );
    const hit =
      sameTest ??
      addedOccs.find((add) => eligibleAdd(add) && isIdenticalAssertion(rem.info, add.info));
    if (hit) {
      usedAdded.add(hit);
      matchedRemoved.set(rem, "moved");
      addMovedOut(rem);
    }
  }

  // Pass 4b: Recognized syntax equivalence with identical target and expected value.
  for (const rem of removedOccs) {
    if (matchedRemoved.has(rem)) continue;
    const hit = addedOccs.find(
      (add) => eligibleAdd(add) && isEquivalentAssertion(rem.info, add.info),
    );
    if (hit) {
      usedAdded.add(hit);
      matchedRemoved.set(rem, "replaced");
      addMovedOut(rem);
    }
  }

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
      if (r.removedCase) {
        pushFinding({
          file,
          line,
          rule: "ASSERTION_REMOVED",
          severity: "block",
          kind: "removed",
        });
        continue;
      }
      if (removedSet.has(r)) {
        const occ = rowToOcc.get(r);
        const matchKind = occ ? matchedRemoved.get(occ) : undefined;
        if (matchKind === "inplace" || matchKind === "weakened") continue;
        if (matchKind === "moved" || matchKind === "replaced") {
          pushFinding({
            file,
            line,
            rule: "ASSERTION_REMOVED",
            severity: "warn",
            kind: matchKind,
            message: "Assertion moved/replaced",
          });
        } else {
          pushFinding({
            file,
            line,
            rule: "ASSERTION_REMOVED",
            severity: "block",
            kind: "removed",
          });
        }
      }
      continue;
    }
    if (r.reformatted) {
      if (
        !isImportLine(r) &&
        (deadGuardRows.has(r) ||
          (source.test(file) && isDeadLine(file, line, true) && assertion.test(code))) &&
        !preExistingDeadReformats.has(r)
      ) {
        flag("TRIVIAL_ASSERTION");
      }
      continue;
    }
    const hits = checks.get(r) ?? [];
    for (const check of hits)
      pushFinding({
        file,
        line,
        ...check,
        severity: registry[check.rule].severity,
      });
    if (
      (deadGuardRows.has(r) || (source.test(file) && isDeadLine(file, line, true) && assertion.test(code))) &&
      !hits.some((h) => h.rule === "TRIVIAL_ASSERTION")
    ) {
      flag("TRIVIAL_ASSERTION");
    }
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
      if (!before) continue;
      const movedOut = movedOutByTest.get(JSON.stringify([file, before.name])) ?? 0;
      if (count(bp, before) - movedOut <= count(ap, t)) continue;
      if (
        !results.some(
          (f) =>
            f.file === file &&
            f.rule === "ASSERTION_REMOVED" &&
            f.severity === "block" &&
            f.line >= before.line &&
            f.line <= before.endLine,
        )
      )
        pushFinding({
          file,
          line: t.line,
          rule: "ASSERTION_REMOVED",
          severity: "block",
          kind: "removed",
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

  // Deduplicate per (file, line, rule) with severity "block" winning over "warn".
  const deduped: CheatFinding[] = [];
  const seenKey = new Map<string, number>();
  for (const f of results) {
    const dk = `${f.file}\0${f.line}\0${f.rule}`;
    const prevIdx = seenKey.get(dk);
    if (prevIdx === undefined) {
      seenKey.set(dk, deduped.length);
      deduped.push(f);
    } else if (f.severity === "block" && deduped[prevIdx].severity !== "block") {
      deduped[prevIdx] = f;
    }
  }
  return { findings: deduped, parseConfidence };
}

export function scan(
  lines: Line[],
  allow: string[] = [],
  allowedLintDisables: string[] = [],
  opts?: ScanOptions,
) {
  return scanWithMeta(lines, allow, allowedLintDisables, opts).findings;
}
