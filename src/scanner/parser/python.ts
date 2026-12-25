import type {
  ExtractedAssertion,
  ExtractedTestDecl,
  ParsedFile,
} from "./types";

const MAX_CHARS = 1024 * 1024;

function stripPyCommentAndStrings(line: string, tripleQuote: string) {
  let code = "";
  let i = 0;
  let open = tripleQuote;
  while (i < line.length) {
    if (open) {
      const idx = line.indexOf(open, i);
      if (idx < 0) return { code, tripleQuote: open };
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
      i++;
      while (i < line.length) {
        const c = line[i++];
        if (c === "\\") i++;
        else if (c === ch) break;
      }
      code += '""';
      continue;
    }
    code += ch;
    i++;
  }
  return { code, tripleQuote: open };
}

function parenDelta(s: string): number {
  let d = 0;
  for (const ch of s) {
    if (ch === "(" || ch === "[" || ch === "{") d++;
    else if (ch === ")" || ch === "]" || ch === "}") d--;
  }
  return d;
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
  let triple = "";
  for (const l of rawLines) {
    const res = stripPyCommentAndStrings(l, triple);
    triple = res.tripleQuote;
    codeLines.push(res.code);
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
      let d = parenDelta(trimmed);
      while (
        (d > 0 || codeLines[endIdx].trimEnd().endsWith("\\")) &&
        endIdx + 1 < codeLines.length
      ) {
        endIdx++;
        full += " " + codeLines[endIdx].trim();
        d += parenDelta(codeLines[endIdx]);
      }
      const isStrong = /==|!=|<|>|\bin\b/.test(full);
      const isShallow = /\bis\s+not\s+None\b/.test(full);
      const isTrivial = /^assert\s+(?:True|not\s+False|1)\s*$/.test(full);
      assertions.push({
        line: lineNo,
        endLine: endIdx + 1,
        callee: "assert",
        target: full
          .replace(/^assert\s+/, "")
          .split(/\s*(?:==|is\s+not\s+None\b)/)[0]
          .trim(),
        rhs: full.split(/==|is\s+not\s+/)[1]?.trim(),
        strength: isStrong ? "strong" : isShallow ? "shallow" : "neutral",
        trivial: isTrivial,
        raw: full,
      });
    } else if (/^self\.assert\w+\s*\(/.test(trimmed)) {
      const m = /^self\.(assert\w+)\s*\(/.exec(trimmed)!;
      const callee = m[1];
      let endIdx = idx;
      let full = trimmed;
      let d = parenDelta(trimmed);
      while (d > 0 && endIdx + 1 < codeLines.length) {
        endIdx++;
        full += " " + codeLines[endIdx].trim();
        d += parenDelta(codeLines[endIdx]);
      }
      const isStrong =
        /^assert(?:Equal|AlmostEqual|DictEqual|ListEqual|SetEqual|In|Greater|Less)/.test(
          callee,
        );
      const isShallow = /^assert(?:IsNotNone|True)$/.test(callee);
      assertions.push({
        line: lineNo,
        endLine: endIdx + 1,
        callee,
        target: full
          .slice(full.indexOf("(") + 1, full.lastIndexOf(")"))
          .split(",")[0]
          .trim(),
        rhs: full
          .slice(full.indexOf("(") + 1, full.lastIndexOf(")"))
          .split(",")[1]
          ?.trim(),
        strength: isStrong ? "strong" : isShallow ? "shallow" : "neutral",
        trivial: false,
        raw: full,
      });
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
      const baseIndent = defMatch[1].length;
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
          const indent = raw.match(/^\s*/)?.[0].length ?? 0;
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
