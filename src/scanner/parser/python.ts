import type {
  ExtractedAssertion,
  ExtractedTestDecl,
  ParsedFile,
} from "./types";

const MAX_CHARS = 1024 * 1024;
const PY_LITERAL_RE = /^(?:True|False|None|-?\d+(?:\.\d+)?|#[0-9a-f]*)$/;

function stripPyCommentAndStrings(line: string, tripleQuote: string) {
  let code = "";
  const literals: string[] = [];
  let i = 0;
  let open = tripleQuote;
  while (i < line.length) {
    if (open) {
      const idx = line.indexOf(open, i);
      if (idx < 0) return { code, tripleQuote: open, literals };
      literals.push(line.slice(i, idx));
      i = idx + open.length;
      open = "";
      code += '""';
      continue;
    }
    const ch = line[i];
    if (ch === "#") break;
    if (ch === "'" || ch === '"') {
      if (line.startsWith(ch.repeat(3), i)) {
        open = ch.repeat(3);
        i += 3;
        continue;
      }
      const start = i;
      i++;
      while (i < line.length) {
        const c = line[i++];
        if (c === "\\") i++;
        else if (c === ch) break;
      }
      literals.push(line.slice(start, i));
      code += '""';
      continue;
    }
    code += ch;
    i++;
  }
  return { code, tripleQuote: open, literals };
}

function parenDelta(s: string): number {
  let d = 0;
  for (const ch of s) {
    if (ch === "(" || ch === "[" || ch === "{") d++;
    else if (ch === ")" || ch === "]" || ch === "}") d--;
  }
  return d;
}

export function pyIndentCols(raw: string): number {
  let col = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === " ") col++;
    else if (ch === "\t") col += 8 - (col % 8);
    else break;
  }
  return col;
}

function encodeLiteral(raw: string): string {
  if ((raw.startsWith("'") || raw.startsWith('"')) && raw.at(-1) === raw[0] && raw.length >= 2) {
    return "#" + Buffer.from(raw.slice(1, -1)).toString("hex");
  }
  return "?";
}

function substituteLiterals(code: string, literals: string[]): string {
  let index = 0;
  return code.replace(/""/g, () => encodeLiteral(literals[index++] ?? ""));
}

function unwrapOuterParens(expr: string): string {
  let s = expr.trim();
  while (s.startsWith("(") && s.endsWith(")")) {
    let depth = 0;
    let wrapsAll = true;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === "(") depth++;
      else if (ch === ")") depth--;
      if (depth === 0 && i < s.length - 1) {
        wrapsAll = false;
        break;
      }
    }
    if (!wrapsAll || depth !== 0) break;
    s = s.slice(1, -1).trim();
  }
  return s;
}

function splitTopLevelArgs(argText: string): string[] {
  const args: string[] = [];
  let depth = 0;
  let current = "";
  for (let i = 0; i < argText.length; i++) {
    const ch = argText[i];
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth--;
    else if (ch === "," && depth === 0) {
      args.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  const tail = current.trim();
  if (tail.length > 0) args.push(tail);
  return args;
}

function findMatchingCloseParen(s: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < s.length; i++) {
    const ch = s[i];
    if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return s.lastIndexOf(")");
}

function splitTopLevelAssert(expr: string): { op?: string; lhs: string; rhs?: string } {
  let depth = 0;
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth--;
    else if (depth === 0) {
      if (expr.startsWith("==", i)) {
        return { op: "==", lhs: expr.slice(0, i).trim(), rhs: expr.slice(i + 2).trim() };
      }
      if (expr.startsWith("!=", i)) {
        return { op: "!=", lhs: expr.slice(0, i).trim(), rhs: expr.slice(i + 2).trim() };
      }
      if (expr.startsWith("<=", i) || expr.startsWith(">=", i)) {
        return { op: expr.slice(i, i + 2), lhs: expr.slice(0, i).trim(), rhs: expr.slice(i + 2).trim() };
      }
      if (ch === "<" || ch === ">") {
        return { op: ch, lhs: expr.slice(0, i).trim(), rhs: expr.slice(i + 1).trim() };
      }
      if (expr.startsWith("is", i)) {
        const prev = i === 0 ? " " : expr[i - 1];
        const m = /^is\s+not\b/.exec(expr.slice(i));
        if (m && !/\w/.test(prev)) {
          return {
            op: "is not",
            lhs: expr.slice(0, i).trim(),
            rhs: expr.slice(i + m[0].length).trim(),
          };
        }
      }
      if (expr.startsWith("in", i)) {
        const prev = i === 0 ? " " : expr[i - 1];
        const next = i + 2 >= expr.length ? " " : expr[i + 2];
        if (!/\w/.test(prev) && !/\w/.test(next)) {
          return {
            op: "in",
            lhs: expr.slice(0, i).trim(),
            rhs: expr.slice(i + 2).trim(),
          };
        }
      }
    }
  }
  return { lhs: expr.trim() };
}

function normExpr(s: string): string {
  return unwrapOuterParens(s).replace(/\s+/g, "");
}

function isTrivialPyAssert(exprWithLiterals: string): boolean {
  const expr = unwrapOuterParens(exprWithLiterals);
  if (/^(?:True|not\s+False|1)$/.test(expr)) return true;
  const parts = splitTopLevelAssert(expr);
  if (parts.op === "==" && parts.rhs !== undefined) {
    const lhs = normExpr(parts.lhs);
    const rhs = normExpr(parts.rhs);
    if (lhs === rhs && lhs !== "?" && PY_LITERAL_RE.test(lhs)) return true;
  }
  return false;
}

function isTrivialPySelfAssert(callee: string, argsWithLiterals: string[]): boolean {
  const a0 = argsWithLiterals[0] !== undefined ? normExpr(argsWithLiterals[0]) : undefined;
  const a1 = argsWithLiterals[1] !== undefined ? normExpr(argsWithLiterals[1]) : undefined;
  if (!a0) return false;
  if (callee === "assertTrue" && (a0 === "True" || a0 === "1")) return true;
  if (callee === "assertFalse" && (a0 === "False" || a0 === "0")) return true;
  if (callee === "assertIs" && a0 === "None" && a1 === "None") return true;
  if (
    callee === "assertIsNotNone" &&
    /^(?:True|False|-?\d+(?:\.\d+)?|#[a-f0-9]*)$/.test(a0)
  ) {
    return true;
  }
  if (
    (callee === "assertEqual" || callee === "assertEquals") &&
    a1 !== undefined &&
    a0 === a1 &&
    PY_LITERAL_RE.test(a0)
  ) {
    return true;
  }
  return false;
}

export function parsePython(src: string): ParsedFile {
  const importLines = new Set<number>();
  const aliases = new Map<string, string>();
  const assertions: ExtractedAssertion[] = [];
  const tests: ExtractedTestDecl[] = [];

  if (src.length > MAX_CHARS) {
    return {
      language: "py",
      confidence: "heuristic",
      assertions,
      tests,
      importLines,
      aliases,
    };
  }

  const rawLines = src
    .replaceAll("\r\n", "\n")
    .replaceAll("\r", "\n")
    .split("\n");
  const codeLines: string[] = [];
  const lineLiterals: string[][] = [];
  let triple = "";
  for (const l of rawLines) {
    const res = stripPyCommentAndStrings(l, triple);
    triple = res.tripleQuote;
    codeLines.push(res.code);
    lineLiterals.push(res.literals);
  }
  if (triple) {
    return {
      language: "py",
      confidence: "heuristic",
      assertions,
      tests,
      importLines,
      aliases,
    };
  }

  // Track import lines and logical statements
  let inImport = false;
  let importDepth = 0;
  for (let idx = 0; idx < codeLines.length; idx++) {
    const lineNo = idx + 1;
    const trimmed = codeLines[idx].trim();
    if (inImport) {
      importLines.add(lineNo);
      importDepth += parenDelta(trimmed);
      if (importDepth <= 0 && !trimmed.endsWith("\\")) {
        inImport = false;
        importDepth = 0;
      }
      continue;
    }
    if (/^(?:import|from)\s+/.test(trimmed)) {
      importLines.add(lineNo);
      const d = parenDelta(trimmed);
      if (d > 0 || trimmed.endsWith("\\")) {
        inImport = true;
        importDepth = d;
      }
      continue;
    }
    // Assertions
    if (/^assert\b/.test(trimmed)) {
      let endIdx = idx;
      let full = trimmed;
      const fullLiterals: string[] = [...lineLiterals[idx]];
      let d = parenDelta(trimmed);
      while (
        (d > 0 || codeLines[endIdx].trimEnd().endsWith("\\")) &&
        endIdx + 1 < codeLines.length
      ) {
        endIdx++;
        full += " " + codeLines[endIdx].trim();
        fullLiterals.push(...lineLiterals[endIdx]);
        d += parenDelta(codeLines[endIdx]);
      }
      const bodyRaw = full.replace(/^assert\s+/, "");
      const bodyLit = substituteLiterals(bodyRaw, fullLiterals);
      const parts = splitTopLevelAssert(unwrapOuterParens(bodyRaw));
      const isStrong =
        parts.op === "==" ||
        parts.op === "!=" ||
        parts.op === "<" ||
        parts.op === ">" ||
        parts.op === "<=" ||
        parts.op === ">=" ||
        parts.op === "in";
      const isShallow = parts.op === "is not" && parts.rhs === "None";
      const isTrivial = isTrivialPyAssert(bodyLit);
      assertions.push({
        line: lineNo,
        endLine: endIdx + 1,
        callee: "assert",
        target: parts.lhs,
        rhs: parts.rhs,
        strength: isStrong ? "strong" : isShallow ? "shallow" : "neutral",
        trivial: isTrivial,
        raw: full,
      });
      idx = endIdx;
      continue;
    } else if (/^self\.assert\w+\s*\(/.test(trimmed)) {
      const m = /^self\.(assert\w+)\s*\(/.exec(trimmed)!;
      const callee = m[1];
      let endIdx = idx;
      let full = trimmed;
      const fullLiterals: string[] = [...lineLiterals[idx]];
      let d = parenDelta(trimmed);
      while (d > 0 && endIdx + 1 < codeLines.length) {
        endIdx++;
        full += " " + codeLines[endIdx].trim();
        fullLiterals.push(...lineLiterals[endIdx]);
        d += parenDelta(codeLines[endIdx]);
      }
      const openIdx = full.indexOf("(");
      const closeIdx = findMatchingCloseParen(full, openIdx);
      const innerRaw =
        openIdx >= 0 && closeIdx > openIdx ? full.slice(openIdx + 1, closeIdx) : "";
      const innerLit = substituteLiterals(innerRaw, fullLiterals);
      const rawArgs = splitTopLevelArgs(innerRaw);
      const litArgs = splitTopLevelArgs(innerLit);
      const isStrong =
        /^assert(?:Equal|AlmostEqual|DictEqual|ListEqual|SetEqual|In|Greater|Less)/.test(
          callee,
        );
      const isShallow = /^assert(?:IsNotNone|True)$/.test(callee);
      const isTrivial = isTrivialPySelfAssert(callee, litArgs);
      assertions.push({
        line: lineNo,
        endLine: endIdx + 1,
        callee,
        target: rawArgs[0],
        rhs: rawArgs[1],
        strength: isStrong ? "strong" : isShallow ? "shallow" : "neutral",
        trivial: isTrivial,
        raw: full,
      });
      idx = endIdx;
      continue;
    } else if (
      /^with\s+(?:pytest\.raises|self\.assertRaises)\s*\(/.test(trimmed)
    ) {
      assertions.push({
        line: lineNo,
        endLine: lineNo,
        callee: "raises",
        strength: "strong",
        trivial: false,
        raw: trimmed,
      });
    }

    // Test function declarations: def test_*(...):
    const defMatch = /^(\s*)(?:async\s+)?def\s+(test_\w*)\s*\(/.exec(
      codeLines[idx],
    );
    if (defMatch) {
      const baseIndent = pyIndentCols(defMatch[1]);
      const name = defMatch[2];
      // Find colon ending signature
      let sigEnd = idx;
      let d = parenDelta(codeLines[idx]);
      while (d > 0 && sigEnd + 1 < codeLines.length) {
        sigEnd++;
        d += parenDelta(codeLines[sigEnd]);
      }
      // Check for single-line suite after colon (e.g. `def test_add(self): self.assertEqual(2+2, 4)`)
      const sigCode = codeLines[sigEnd];
      const colonIdx = sigCode.lastIndexOf(":");
      const inlineBody =
        colonIdx >= 0 ? sigCode.slice(colonIdx + 1).trim() : "";
      let hasMeaningful =
        inlineBody.length > 0 &&
        inlineBody !== "pass" &&
        inlineBody !== "..." &&
        inlineBody !== '""';
      let bodyEnd = sigEnd + 1;
      if (!inlineBody) {
        // Inspect indented body lines
        let j = sigEnd + 1;
        while (j < rawLines.length) {
          const raw = rawLines[j];
          const t = codeLines[j].trim();
          if (t === '""') {
            j++;
            continue;
          }
          if (!t || t.startsWith("#")) {
            j++;
            continue;
          }
          const indent = pyIndentCols(raw);
          if (indent <= baseIndent) break;
          bodyEnd = j + 1;
          const cTrim = codeLines[j].trim();
          // pass, ..., or pure docstring literal count as empty
          if (
            cTrim === "pass" ||
            cTrim === "..." ||
            cTrim === '""' ||
            cTrim === ""
          ) {
            j++;
            continue;
          }
          hasMeaningful = true;
          j++;
        }
      }
      tests.push({
        line: lineNo,
        endLine: bodyEnd,
        name,
        skippedOrOnly: false,
        emptyBody: !hasMeaningful,
      });
    }
  }

  return {
    language: "py",
    confidence: "structural",
    assertions,
    tests,
    importLines,
    aliases,
  };
}
