import type {
  ExtractedAssertion,
  ExtractedTestDecl,
  ParsedFile,
} from "./types";

export type TokKind = "id" | "num" | "str" | "regex" | "punct" | "op";
export type Tok = { kind: TokKind; value: string; line: number; endLine: number };

const MAX_TOKENS = 200000;
const MAX_CHARS = 1024 * 1024;

const REGEX_PREV_KEYWORDS = new Set([
  "return",
  "throw",
  "case",
  "in",
  "of",
  "typeof",
  "void",
  "delete",
  "new",
  "else",
  "do",
  "yield",
  "await",
]);

const STRONG_MATCHERS = new Set([
  "toBe",
  "toEqual",
  "toStrictEqual",
  "strictEqual",
  "deepStrictEqual",
  "deepEqual",
  "equal",
  "notEqual",
  "notStrictEqual",
]);
const SHALLOW_MATCHERS = new Set([
  "toBeDefined",
  "toBeTruthy",
  "not.toBeNull",
  "not.toBeUndefined",
]);
const LITERAL_RE =
  /^(?:true|false|null|undefined|-?\d+(?:\.\d+)?|["'`].*["'`])$/s;

export function tokenizeJs(src: string): { tokens: Tok[]; ok: boolean } {
  if (src.length > MAX_CHARS) return { tokens: [], ok: false };
  const tokens: Tok[] = [];
  let text = src.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
  let i = 0;
  let line = 1;
  let ok = true;
  const tplBraceStack: number[] = [];

  text = text.replace(
    /(<[A-Za-z][^<>\n]*>)([^<>{}\n]+)(?=<\/)/g,
    (_, tag, body) => tag + " ".repeat(body.length),
  );
  const canStartRegex = () => {
    const prev = tokens.at(-1);
    if (!prev) return true;
    if (prev.kind === "punct")
      return ["(", "[", "{", ",", ";", ":"].includes(prev.value);
    if (prev.kind === "op") return !["!", "++", "--", ">"].includes(prev.value);
    if (prev.kind === "id") return REGEX_PREV_KEYWORDS.has(prev.value);
    return false;
  };

  while (i < text.length) {
    if (tokens.length > MAX_TOKENS) return { tokens, ok: false };
    const ch = text[i];
    if (ch === "\n") {
      line++;
      i++;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\f" || ch === "\v") {
      i++;
      continue;
    }
    // Line comment
    if (ch === "/" && text[i + 1] === "/") {
      const nl = text.indexOf("\n", i + 2);
      if (nl < 0) break;
      i = nl;
      continue;
    }
    // Block comment
    if (ch === "/" && text[i + 1] === "*") {
      const close = text.indexOf("*/", i + 2);
      if (close < 0) {
        ok = false;
        break;
      }
      for (let k = i + 2; k < close; k++) if (text[k] === "\n") line++;
      i = close + 2;
      continue;
    }
    // String literal
    if (ch === "'" || ch === '"') {
      const start = i++;
      const startLine = line;
      let closed = false;
      while (i < text.length) {
        const c = text[i++];
        if (c === "\\") {
          if (text[i] === "\n") line++;
          i++;
        } else if (c === "\n") {
          line++;
          break;
        } else if (c === ch) {
          closed = true;
          break;
        }
      }
      if (!closed) ok = false;
      tokens.push({
        kind: "str",
        value: text.slice(start, i),
        line: startLine,
        endLine: line,
      });
      continue;
    }
    // Template literal
    if (ch === "`") {
      const start = i++;
      const startLine = line;
      let closed = false;
      while (i < text.length) {
        const c = text[i++];
        if (c === "\\") {
          if (text[i] === "\n") line++;
          i++;
        } else if (c === "\n") {
          line++;
        } else if (c === "$" && text[i] === "{") {
          i++;
          tplBraceStack.push(0);
          tokens.push({
            kind: "str",
            value: text.slice(start, i),
            line: startLine,
            endLine: line,
          });
          tokens.push({ kind: "punct", value: "{", line, endLine: line });
          closed = true;
          break;
        } else if (c === "`") {
          closed = true;
          tokens.push({
            kind: "str",
            value: text.slice(start, i),
            line: startLine,
            endLine: line,
          });
          break;
        }
      }
      if (!closed) ok = false;
      continue;
    }
    // Regex literal
    if (ch === "/" && text[i - 1] !== "<" && canStartRegex()) {
      const start = i++;
      const startLine = line;
      let inClass = false;
      let closed = false;
      while (i < text.length) {
        const c = text[i++];
        if (c === "\\") {
          if (i < text.length) i++;
        } else if (c === "\n") {
          line++;
          break;
        } else if (c === "[") inClass = true;
        else if (c === "]") inClass = false;
        else if (c === "/" && !inClass) {
          closed = true;
          break;
        }
      }
      while (i < text.length && /[a-z]/i.test(text[i])) i++;
      if (!closed) ok = false;
      tokens.push({
        kind: "regex",
        value: text.slice(start, i),
        line: startLine,
        endLine: line,
      });
      continue;
    }
    // Closing brace ending a template interpolation
    if (ch === "}" && tplBraceStack.length > 0) {
      const depth = tplBraceStack[tplBraceStack.length - 1];
      if (depth === 0) {
        tplBraceStack.pop();
        tokens.push({ kind: "punct", value: "}", line, endLine: line });
        const start = ++i;
        const startLine = line;
        let closed = false;
        while (i < text.length) {
          const c = text[i++];
          if (c === "\\") {
            if (text[i] === "\n") line++;
            i++;
          } else if (c === "\n") line++;
          else if (c === "$" && text[i] === "{") {
            i++;
            tplBraceStack.push(0);
            tokens.push({
              kind: "str",
              value: "`" + text.slice(start, i),
              line: startLine,
              endLine: line,
            });
            tokens.push({ kind: "punct", value: "{", line, endLine: line });
            closed = true;
            break;
          } else if (c === "`") {
            closed = true;
            tokens.push({
              kind: "str",
              value: "`" + text.slice(start, i),
              line: startLine,
              endLine: line,
            });
            break;
          }
        }
        if (!closed) ok = false;
        continue;
      } else {
        tplBraceStack[tplBraceStack.length - 1] = depth - 1;
      }
    } else if (ch === "{" && tplBraceStack.length > 0) {
      tplBraceStack[tplBraceStack.length - 1]++;
    }
    // Number
    if (/[0-9]/.test(ch)) {
      const start = i;
      while (i < text.length && /[0-9a-fA-FxXoObB._n]/.test(text[i])) i++;
      tokens.push({
        kind: "num",
        value: text.slice(start, i),
        line,
        endLine: line,
      });
      continue;
    }
    // Identifier
    if (/[a-zA-Z_$]/.test(ch)) {
      const start = i;
      while (i < text.length && /[a-zA-Z0-9_$]/.test(text[i])) i++;
      tokens.push({
        kind: "id",
        value: text.slice(start, i),
        line,
        endLine: line,
      });
      continue;
    }
    // Multi-char operators
    const three = text.slice(i, i + 3);
    if (three === "===" || three === "!==" || three === "...") {
      tokens.push({ kind: "op", value: three, line, endLine: line });
      i += 3;
      continue;
    }
    const two = text.slice(i, i + 2);
    if (
      [
        "==",
        "!=",
        "<=",
        ">=",
        "=>",
        "&&",
        "||",
        "??",
        "?.",
        "++",
        "--",
      ].includes(two)
    ) {
      tokens.push({
        kind: two === "=>" || two === "?." ? "punct" : "op",
        value: two,
        line,
        endLine: line,
      });
      i += 2;
      continue;
    }
    if ("(){}[],.;:".includes(ch)) {
      tokens.push({ kind: "punct", value: ch, line, endLine: line });
    } else {
      tokens.push({ kind: "op", value: ch, line, endLine: line });
    }
    i++;
  }
  if (tplBraceStack.length > 0) ok = false;
  return { tokens, ok };
}

export function matchClosing(
  tokens: Tok[],
  openIdx: number,
  open: string,
  close: string,
): number {
  let depth = 0;
  for (let i = openIdx; i < tokens.length; i++) {
    const v = tokens[i].value;
    if (v === open) depth++;
    else if (v === close) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function splitArgs(tokens: Tok[], openIdx: number, closeIdx: number): string[] {
  const args: string[] = [];
  let depth = 0;
  let cur: string[] = [];
  for (let i = openIdx + 1; i < closeIdx; i++) {
    const v = tokens[i].value;
    if (v === "(" || v === "[" || v === "{") depth++;
    else if (v === ")" || v === "]" || v === "}") depth--;
    else if (v === "," && depth === 0) {
      args.push(cur.join(""));
      cur = [];
      continue;
    }
    cur.push(v);
  }
  if (cur.length) args.push(cur.join(""));
  return args;
}

function isSimpleLiteral(s: string | undefined): boolean {
  return !!s && LITERAL_RE.test(s.trim());
}

export function parseJsTs(src: string): ParsedFile {
  const { tokens, ok } = tokenizeJs(src);
  const importLines = new Set<number>();
  const aliases = new Map<string, string>();
  const assertions: ExtractedAssertion[] = [];
  const tests: ExtractedTestDecl[] = [];

  if (!ok) {
    return {
      language: "js",
      confidence: "heuristic",
      assertions,
      tests,
      importLines,
      aliases,
    };
  }

  let braceBalance = 0;
  let parenBalance = 0;
  for (const t of tokens) {
    if (t.value === "{") braceBalance++;
    else if (t.value === "}") braceBalance--;
    else if (t.value === "(") parenBalance++;
    else if (t.value === ")") parenBalance--;
    if (braceBalance < 0 || parenBalance < 0) {
      return {
        language: "js",
        confidence: "heuristic",
        assertions,
        tests,
        importLines,
        aliases,
      };
    }
  }
  if (braceBalance !== 0 || parenBalance !== 0) {
    return {
      language: "js",
      confidence: "heuristic",
      assertions,
      tests,
      importLines,
      aliases,
    };
  }

  // Pass 1: import declarations + assert/expect aliases
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (
      t.kind === "id" &&
      t.value === "import" &&
      tokens[i + 1]?.value !== "(" &&
      tokens[i + 1]?.value !== "."
    ) {
      const startLine = t.line;
      let j = i + 1;
      let endLine = startLine;
      while (j < tokens.length) {
        const cur = tokens[j];
        endLine = cur.endLine;
        if (cur.value === ";") break;
        if (cur.kind === "str") {
          const mod = cur.value.slice(1, -1);
          if (
            mod === "node:assert" ||
            mod === "node:assert/strict" ||
            mod === "assert"
          ) {
            for (let k = i + 1; k < j; k++)
              if (
                [
                  "strictEqual",
                  "deepStrictEqual",
                  "ok",
                  "throws",
                  "rejects",
                  "equal",
                ].includes(tokens[k].value)
              ) {
                aliases.set(
                  tokens[k + 1]?.value === "as"
                    ? tokens[k + 2].value
                    : tokens[k].value,
                  tokens[k].value,
                );
              }
            // Scan import clause between i+1 and j-1
            for (let k = i + 1; k < j; k++) {
              if (
                tokens[k].kind === "id" &&
                tokens[k].value === "as" &&
                tokens[k + 1]?.kind === "id"
              ) {
                if (!aliases.has(tokens[k + 1].value))
                  aliases.set(tokens[k + 1].value, "assert");
              } else if (
                k === i + 1 &&
                tokens[k].kind === "id" &&
                tokens[k].value !== "type"
              ) {
                aliases.set(tokens[k].value, "assert");
              }
            }
          }
          if (tokens[j + 1]?.value === ";") {
            j++;
            endLine = tokens[j].endLine;
          }
          break;
        }
        j++;
      }
      for (let ln = startLine; ln <= endLine; ln++) importLines.add(ln);
      i = j;
    }
  }

  // Pass 2: assertions & test declarations
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (importLines.has(t.line)) continue;
    if (t.kind !== "id") continue;
    // Skip property access like foo.assert or foo.test (except test.only / test.skip etc.)
    const prev = tokens[i - 1];
    if (
      prev?.value === "." &&
      t.value === "should" &&
      tokens[i + 1]?.value === "."
    ) {
      assertions.push({
        line: t.line,
        endLine: t.line,
        callee: "should",
        strength: "neutral",
        trivial: false,
        raw: "should",
      });
      continue;
    }
    if (
      prev?.value === "." &&
      !(t.value === "assert" && tokens[i - 2]?.value === "t")
    )
      continue;

    // Test declaration: test(...) / it(...) / test.only(...) / test.skip(...)
    if (t.value === "test" || t.value === "it") {
      let mod = "";
      let openIdx = i + 1;
      if (
        tokens[openIdx]?.value === "." &&
        tokens[openIdx + 1]?.kind === "id"
      ) {
        mod = tokens[openIdx + 1].value;
        openIdx += 2;
      }
      if (tokens[openIdx]?.value === "(") {
        const closeIdx = matchClosing(tokens, openIdx, "(", ")");
        if (closeIdx > openIdx) {
          const nameTok = tokens[openIdx + 1];
          const testName =
            nameTok?.kind === "str" ? nameTok.value.slice(1, -1) : "";
          // Find callback arrow or function body inside the argument list
          let emptyBody = false;
          for (let k = openIdx + 1; k < closeIdx; k++) {
            const cur = tokens[k];
            if (cur.value === "=>" && tokens[k + 1]?.value === "{") {
              const bClose = matchClosing(tokens, k + 1, "{", "}");
              if (bClose === k + 2) emptyBody = true;
              break;
            }
            if (cur.kind === "id" && cur.value === "function") {
              const fParen = tokens.findIndex(
                (tok, idx) => idx > k && idx < closeIdx && tok.value === "(",
              );
              if (fParen > 0) {
                const fParenClose = matchClosing(tokens, fParen, "(", ")");
                if (fParenClose > 0 && tokens[fParenClose + 1]?.value === "{") {
                  const bClose = matchClosing(
                    tokens,
                    fParenClose + 1,
                    "{",
                    "}",
                  );
                  if (bClose === fParenClose + 2) emptyBody = true;
                }
              }
              break;
            }
          }
          tests.push({
            line: t.line,
            endLine: tokens[closeIdx].endLine,
            name: testName,
            skippedOrOnly: ["skip", "only", "todo", "fixme"].includes(mod),
            emptyBody:
              emptyBody && !["skip", "only", "todo", "fixme"].includes(mod),
          });
        }
      }
      continue;
    }

    // Assertion: expect(...).matcher(...)
    if (t.value === "expect") {
      let open = i + 1;
      if (tokens[open]?.value === "<")
        open = matchClosing(tokens, open, "<", ">") + 1;
      if (tokens[open]?.value === "?.") open++;
      if (
        tokens[open]?.value === "." &&
        ["poll", "soft"].includes(tokens[open + 1]?.value)
      )
        open += 2;
      if (tokens[open]?.value !== "(") continue;
      const closeIdx = matchClosing(tokens, open, "(", ")");
      if (closeIdx < 0) continue;
      const expectArgs = splitArgs(tokens, open, closeIdx);
      const target = expectArgs[0];
      let j = closeIdx + 1;
      const chain: string[] = [];
      while (tokens[j]?.value === "." && tokens[j + 1]?.kind === "id") {
        chain.push(tokens[j + 1].value);
        j += 2;
      }
      if (!chain.length || tokens[j]?.value !== "(") continue;
      const mClose = matchClosing(tokens, j, "(", ")");
      if (mClose < 0) continue;
      const matcher = chain.join(".");
      const mArgs = splitArgs(tokens, j, mClose);
      const rhs = mArgs[0];
      const strength = STRONG_MATCHERS.has(matcher)
        ? "strong"
        : SHALLOW_MATCHERS.has(matcher) ||
            (matcher === "toBeGreaterThan" && rhs === "-1") ||
            (matcher === "toBeGreaterThanOrEqual" && rhs === "0") ||
            (matcher === "toBeInstanceOf" && rhs === "Object")
          ? "shallow"
          : "neutral";
      const trivial =
        (matcher === "toBeTruthy" && target === "true") ||
        (matcher === "toBeFalsy" && target === "false") ||
        (["toBe", "toEqual", "toStrictEqual"].includes(matcher) &&
          !!target &&
          target === rhs) ||
        (matcher === "toMatchObject" && rhs === "{}");
      assertions.push({
        line: t.line,
        endLine: tokens[mClose].endLine,
        callee: `expect.${matcher}`,
        strength,
        trivial,
        target,
        rhs,
        raw: `expect(${target ?? ""}).${matcher}(${rhs ?? ""})`,
      });
      continue;
    }

    // Assertion: assert(...) or assert.equal(...) or alias
    const isAssert = t.value === "assert" || aliases.has(t.value);
    if (isAssert) {
      let method = aliases.get(t.value) ?? "assert";
      let openIdx = i + 1;
      if (
        tokens[openIdx]?.value === "." &&
        tokens[openIdx + 1]?.kind === "id"
      ) {
        method = tokens[openIdx + 1].value;
        openIdx += 2;
      }
      if (tokens[openIdx]?.value !== "(") continue;
      const closeIdx = matchClosing(tokens, openIdx, "(", ")");
      if (closeIdx < 0) continue;
      const aArgs = splitArgs(tokens, openIdx, closeIdx);
      const target = aArgs[0];
      const rhs = aArgs[1];
      const strength = STRONG_MATCHERS.has(method) ? "strong" : "neutral";
      const trivial =
        (["assert", "ok"].includes(method) &&
          (target === "true" || target === "1")) ||
        (["equal", "strictEqual", "deepStrictEqual", "deepEqual"].includes(
          method,
        ) &&
          !!target &&
          target === rhs);
      assertions.push({
        line: t.line,
        endLine: tokens[closeIdx].endLine,
        callee: method === "assert" ? "assert" : `assert.${method}`,
        strength,
        trivial,
        target,
        rhs,
        raw: `${method === "assert" ? "assert" : "assert." + method}(${aArgs.join(",")})`,
      });
    }
  }

  return {
    language: "js",
    confidence: "structural",
    assertions,
    tests,
    importLines,
    aliases,
  };
}
