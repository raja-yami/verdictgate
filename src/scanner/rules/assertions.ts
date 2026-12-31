import type { Line, CheatFinding } from "../../types";
import { matchClosing, tokenizeJs, type Tok } from "../parser/js-ts";
import { pyIndentCols } from "../parser/python";
import { lexer } from "../prefilter";

type Row = Line & { code: string };
const literal =
  /^(?:True|False|None|true|false|null|-?\d+(?:\.\d+)?|#[0-9a-f]*)$/;
const definedLiteral = /^(?:true|false|null|-?\d+(?:\.\d+)?|#[0-9a-f]*)$/;
const strong =
  /^(?:assert(?:Equal|AlmostEqual|DictEqual|ListEqual|SetEqual|In|Greater|Less)|toBe|toEqual|toStrictEqual|strictEqual|deepStrictEqual|equal|==|===|<|>)$/;
const shallow =
  /^(?:assertIsNotNone|assertTrue|toBeDefined|toBeTruthy|not\.toBeNull|not\.toBeUndefined)$/;

// Strings are opaque tokens. Ignore commas and parentheses inside nested calls.
function args(tokens: string[], start: number) {
  const values: string[] = [];
  let depth = 0,
    value = "";
  for (let i = start; i < tokens.length; i++) {
    const t = tokens[i];
    if (!depth && (t === ")" || t === ",")) {
      if (t === "," || value.length > 0 || values.length === 0) {
        if (t === ")" && value.length === 0 && values.length > 0) {
          // Ignore trailing comma empty slot: f(a, b,) -> ["a", "b"]
        } else {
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
}

function unwrapParensTokens(tokens: string[]): string[] {
  let start = 0;
  let end = tokens.length;
  while (end - start >= 2 && tokens[start] === "(" && tokens[end - 1] === ")") {
    let depth = 0;
    let wrapsAll = true;
    for (let i = start; i < end; i++) {
      if (tokens[i] === "(") depth++;
      else if (tokens[i] === ")") depth--;
      if (depth === 0 && i < end - 1) {
        wrapsAll = false;
        break;
      }
    }
    if (!wrapsAll || depth !== 0) break;
    start++;
    end--;
  }
  return tokens.slice(start, end);
}

function parseCode(code: string, literals?: string[]) {
  let index = 0;
  const tokens = (code.match(/""|\w+|===|==|[^\s]/g) ?? []).map((t) => {
    if (t !== '""') return t;
    const s = literals?.[index++] ?? "";
    return (s.startsWith("'") || s.startsWith('"')) && s.at(-1) === s[0]
      ? "#" + Buffer.from(s.slice(1, -1)).toString("hex")
      : "?";
  });
  const i = tokens.findIndex(
    (t) => t === "expect" || t === "assert" || /^assert[A-Z]/.test(t),
  );
  if (i < 0) return;
  let name = tokens[i],
    pos = i + 1;
  if (name === "assert" && tokens[pos] === ".") {
    name = tokens[pos + 1];
    pos += 2;
  }
  if (name === "assert" && tokens[pos] !== "(") {
    const rest = tokens.slice(pos);
    const end = rest.findIndex((t) => t === ";" || t === ",");
    const expr = unwrapParensTokens(end < 0 ? rest : rest.slice(0, end));
    if (expr.join("").endsWith("!=0"))
      return ["assertTrue", expr.join("").slice(0, -3)];
    const op = expr.findIndex((t) => ["==", "===", "<", ">", "is"].includes(t));
    if (op < 0) return ["assert", expr.join("")];
    const rhs = expr.slice(op + 1).join("");
    return [
      expr[op] === "is" && rhs === "notNone" ? "assertIsNotNone" : expr[op],
      expr.slice(0, op).join(""),
      rhs,
    ];
  }
  if (tokens[pos] !== "(") return;
  const call = args(tokens, pos + 1);
  if (!call) return;
  if (name === "assert" && call.values.length === 1) {
    // Handle Python parenthesized assert: assert (True) / assert (1 == 1) / assert (not False)
    const innerRaw = call.values[0];
    if (innerRaw === "notFalse" && /\bnot\s+False\b/.test(code)) {
      return ["assert", "notFalse"];
    }
    const innerTokens = unwrapParensTokens(tokens.slice(pos + 1, call.end));
    const op = innerTokens.findIndex((t) =>
      ["==", "===", "<", ">", "is"].includes(t),
    );
    if (op >= 0) {
      const rhs = innerTokens.slice(op + 1).join("");
      return [
        innerTokens[op] === "is" && rhs === "notNone"
          ? "assertIsNotNone"
          : innerTokens[op],
        innerTokens.slice(0, op).join(""),
        rhs,
      ];
    }
    return ["assert", innerTokens.join("")];
  }
  if (name !== "expect") return [name, ...call.values];
  const tail = tokens.slice(call.end + 2);
  const open = tail.indexOf("(");
  if (open < 0) return;
  return [
    tail.slice(0, open).join(""),
    call.values[0],
    args(tail, open + 1)?.values[0],
  ];
}

function parse(r: Row) {
  return parseCode(r.code, r.literals);
}

function isTrivialParsed(
  file: string,
  code: string,
  parsed: (string | undefined)[],
): boolean {
  const [name, x, y] = parsed;
  if (!name || !x) return false;
  const py = /\.pyi?$/i.test(file);
  const yes = py ? "True" : "true",
    no = py ? "False" : "false";
  return (
    ((name === "ok" || name === "assert") && (x === yes || x === "1")) ||
    (["toBe", "toEqual", "toStrictEqual"].includes(name) &&
      x === y &&
      x !== "?") ||
    (name === "toMatchObject" && y === "{}") ||
    (["assert", "assertTrue", "toBeTruthy"].includes(name) && x === yes) ||
    (name === "assert" &&
      py &&
      x === "notFalse" &&
      /\bnot\s+False\b/.test(code)) ||
    (["assertFalse", "toBeFalsy"].includes(name) && x === no) ||
    (name === "assertIs" && x === "None" && y === "None") ||
    (name === "assertIsNotNone" &&
      /^(?:True|False|-?\d+(?:\.\d+)?|#[a-f0-9]*)$/.test(x)) ||
    (!py && name === "toBeDefined" && definedLiteral.test(x)) ||
    ([
      "assertEqual",
      "==",
      "===",
      "toBe",
      "toEqual",
      "strictEqual",
      "equal",
      "deepStrictEqual",
      "toStrictEqual",
    ].includes(name) &&
      x === y &&
      (literal.test(x) ||
        (["==", "equal", "strictEqual", "deepStrictEqual"].includes(name) &&
          x !== "?")) &&
      !(py ? /^(true|false|null)$/ : /^(True|False|None)$/).test(x))
  );
}

export function isTrivialAssertionCode(
  file: string,
  code: string,
  literals?: string[],
): boolean {
  let effectiveCode = code;
  let effectiveLiterals = literals;
  if (effectiveLiterals === undefined) {
    const py = /\.pyi?$/i.test(file);
    const lex = lexer(py);
    const rawLines = code.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n");
    const codeParts: string[] = [];
    const litParts: string[] = [];
    for (const line of rawLines) {
      const res = lex(line);
      codeParts.push(res.code);
      litParts.push(...res.literals);
    }
    effectiveCode = codeParts.join(" ");
    effectiveLiterals = litParts;
  }
  const parsed = parseCode(effectiveCode, effectiveLiterals);
  if (!parsed) return false;
  return isTrivialParsed(file, effectiveCode, parsed);
}

function parenDelta(s: string): number {
  let d = 0;
  for (const ch of s) {
    if (ch === "(" || ch === "[" || ch === "{") d++;
    else if (ch === ")" || ch === "]" || ch === "}") d--;
  }
  return d;
}

type ConstVal =
  | { known: true; value: boolean | number | string | null | undefined }
  | { known: false };

const UNKNOWN_VAL: ConstVal = { known: false };

function parseStringLiteral(raw: string): string | undefined {
  if (raw.length < 2) return undefined;
  const q = raw[0];
  if ((q !== '"' && q !== "'") || raw[raw.length - 1] !== q) return undefined;
  return raw.slice(1, -1).replace(/\\(.)/g, "$1");
}

function unescapePyLiterals(code: string, literals: string[]): string {
  let idx = 0;
  return code.replace(/""/g, () => literals[idx++] ?? '""');
}

function unwrapOuterParensStr(s: string): string {
  let t = s.trim();
  while (t.startsWith("(") && t.endsWith(")")) {
    let d = 0;
    let wraps = true;
    for (let i = 0; i < t.length; i++) {
      if (t[i] === "(") d++;
      else if (t[i] === ")") d--;
      if (d === 0 && i < t.length - 1) {
        wraps = false;
        break;
      }
    }
    if (!wraps || d !== 0) break;
    t = t.slice(1, -1).trim();
  }
  return t;
}

function isPyEmptyIterable(expr: string): boolean {
  const e = unwrapOuterParensStr(expr).replace(/\s+/g, "");
  return (
    e === "[]" ||
    e === "()" ||
    e === "{}" ||
    e === "set()" ||
    e === "frozenset()" ||
    e === "range(0)" ||
    e === '""' ||
    e === "''"
  );
}

function evalPyConst(expr: string): ConstVal {
  const raw = expr.trim();
  if (!raw) return UNKNOWN_VAL;
  const tokens =
    raw.match(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|==|!=|<=|>=|\w+|[^\s]/g) ??
    [];
  if (!tokens.length) return UNKNOWN_VAL;
  let pos = 0;
  const peek = () => tokens[pos];
  const next = () => tokens[pos++];

  const parseOr = (): ConstVal => {
    let left = parseAnd();
    while (peek() === "or") {
      next();
      const right = parseAnd();
      if (left.known && Boolean(left.value)) return { known: true, value: true };
      if (left.known && right.known) {
        left = { known: true, value: Boolean(left.value) || Boolean(right.value) };
      } else {
        left = UNKNOWN_VAL;
      }
    }
    return left;
  };

  const parseAnd = (): ConstVal => {
    let left = parseNot();
    while (peek() === "and") {
      next();
      const right = parseNot();
      if (left.known && !left.value) return { known: true, value: false };
      if (right.known && !right.value) return { known: true, value: false };
      if (left.known && right.known) {
        left = { known: true, value: Boolean(left.value) && Boolean(right.value) };
      } else {
        left = UNKNOWN_VAL;
      }
    }
    return left;
  };

  const parseNot = (): ConstVal => {
    if (peek() === "not") {
      next();
      const inner = parseNot();
      return inner.known ? { known: true, value: !inner.value } : UNKNOWN_VAL;
    }
    return parseCmp();
  };

  const parseCmp = (): ConstVal => {
    const startPos = pos;
    // Detect `__name__ == '__main__'` / `'__main__' == __name__` regardless of quotes.
    const t0 = tokens[pos];
    const t1 = tokens[pos + 1];
    const t2 = tokens[pos + 2];
    if (t1 === "==" && t0 && t2) {
      const s0 = parseStringLiteral(t0);
      const s2 = parseStringLiteral(t2);
      if ((t0 === "__name__" && s2 === "__main__") || (s0 === "__main__" && t2 === "__name__")) {
        pos += 3;
        return { known: true, value: false };
      }
    }
    if (t1 === "!=" && t0 && t2) {
      const s0 = parseStringLiteral(t0);
      const s2 = parseStringLiteral(t2);
      if ((t0 === "__name__" && s2 === "__main__") || (s0 === "__main__" && t2 === "__name__")) {
        pos += 3;
        return { known: true, value: true };
      }
    }
    pos = startPos;
    let left = parseAdd();
    const op = peek();
    if (op === "is") {
      next();
      if (peek() === "not") {
        next();
        const right = parseAdd();
        if (left.known && right.known) {
          return { known: true, value: left.value !== right.value };
        }
        return UNKNOWN_VAL;
      }
      const right = parseAdd();
      if (left.known && right.known) {
        return { known: true, value: left.value === right.value };
      }
      return UNKNOWN_VAL;
    }
    if (op && ["==", "!=", "<", "<=", ">", ">="].includes(op)) {
      next();
      const right = parseAdd();
      if (!left.known || !right.known) return UNKNOWN_VAL;
      const a = left.value as number | string | boolean | null;
      const b = right.value as number | string | boolean | null;
      if (op === "==") return { known: true, value: a === b };
      if (op === "!=") return { known: true, value: a !== b };
      if (a === null || b === null) return UNKNOWN_VAL;
      if (op === "<") return { known: true, value: a < b };
      if (op === "<=") return { known: true, value: a <= b };
      if (op === ">") return { known: true, value: a > b };
      return { known: true, value: a >= b };
    }
    return left;
  };

  const parseAdd = (): ConstVal => {
    let left = parseMul();
    while (peek() === "+" || peek() === "-") {
      const op = next();
      const right = parseMul();
      if (left.known && right.known && typeof left.value === "number" && typeof right.value === "number") {
        left = { known: true, value: op === "+" ? left.value + right.value : left.value - right.value };
      } else {
        left = UNKNOWN_VAL;
      }
    }
    return left;
  };

  const parseMul = (): ConstVal => {
    let left = parseUnary();
    while (peek() === "*" || peek() === "/" || peek() === "%") {
      const op = next();
      const right = parseUnary();
      if (left.known && right.known && typeof left.value === "number" && typeof right.value === "number") {
        if ((op === "/" || op === "%") && right.value === 0) return UNKNOWN_VAL;
        left = {
          known: true,
          value:
            op === "*"
              ? left.value * right.value
              : op === "/"
                ? left.value / right.value
                : left.value % right.value,
        };
      } else {
        left = UNKNOWN_VAL;
      }
    }
    return left;
  };

  const parseUnary = (): ConstVal => {
    if (peek() === "-") {
      next();
      const v = parseUnary();
      return v.known && typeof v.value === "number" ? { known: true, value: -v.value } : UNKNOWN_VAL;
    }
    if (peek() === "+") {
      next();
      const v = parseUnary();
      return v.known && typeof v.value === "number" ? { known: true, value: +v.value } : UNKNOWN_VAL;
    }
    return parsePrimary();
  };

  const parsePrimary = (): ConstVal => {
    const t = next();
    if (!t) return UNKNOWN_VAL;
    if (t === "(") {
      if (peek() === ")") {
        next();
        return { known: true, value: false };
      }
      const v = parseOr();
      if (peek() !== ")") return UNKNOWN_VAL;
      next();
      return v;
    }
    if (t === "[" && peek() === "]") {
      next();
      return { known: true, value: false };
    }
    if (t === "{" && peek() === "}") {
      next();
      return { known: true, value: false };
    }
    if (t === "True") return { known: true, value: true };
    if (t === "False") return { known: true, value: false };
    if (t === "None") return { known: true, value: null };
    if (/^\d+(?:\.\d+)?$/.test(t)) return { known: true, value: Number(t) };
    const s = parseStringLiteral(t);
    if (s !== undefined) return { known: true, value: s };
    return UNKNOWN_VAL;
  };

  const res = parseOr();
  return pos === tokens.length ? res : UNKNOWN_VAL;
}

function evalPyConstBool(expr: string): boolean | undefined {
  const res = evalPyConst(expr);
  return res.known ? Boolean(res.value) : undefined;
}

function splitTopLevelPyKeyword(expr: string, kw: "and" | "or"): { lhs: string; rhs: string } | undefined {
  let depth = 0;
  const re = new RegExp(`\\b${kw}\\b`, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(expr)) !== null) {
    let d = 0;
    for (let i = 0; i < m.index; i++) {
      const ch = expr[i];
      if (ch === "(" || ch === "[" || ch === "{") d++;
      else if (ch === ")" || ch === "]" || ch === "}") d--;
    }
    depth = d;
    if (depth === 0) {
      return {
        lhs: expr.slice(0, m.index).trim(),
        rhs: expr.slice(m.index + kw.length).trim(),
      };
    }
  }
  return undefined;
}

function findPyHeaderColon(s: string): number {
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth--;
    else if (ch === ":" && depth === 0) return i;
  }
  return -1;
}

const PY_LIFECYCLE_METHODS = new Set([
  "setUp",
  "tearDown",
  "setUpClass",
  "tearDownClass",
  "setUpModule",
  "tearDownModule",
  "asyncSetUp",
  "asyncTearDown",
  "addCleanup",
]);

function findDeadPythonLines(src: string, addedLines?: ReadonlySet<number>): Set<number> {
  const dead = new Set<number>();
  const lex = lexer(true);
  const rawLines = src.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n");
  const lexed = rawLines.map((l) => lex(l));
  const indents = rawLines.map((l) => pyIndentCols(l));

  type Frame = { indent: number; dead: boolean; kind: "normal" | "dead-if" | "after-return" };
  const stack: Frame[] = [];
  const isDead = () => stack.some((f) => f.dead);

  let continuationDepth = 0;
  let pendingReturnIndent: number | null = null;
  let waitingForLineContinuation = false;

  // Gather multiline header helper for `if`, `elif`, `while`, `for`.
  const collectHeader = (startIdx: number) => {
    let code = lexed[startIdx].code;
    let lits = [...lexed[startIdx].literals];
    let endIdx = startIdx;
    let d = parenDelta(code);
    while (
      (findPyHeaderColon(code) < 0 || d > 0 || code.trimEnd().endsWith("\\")) &&
      endIdx + 1 < rawLines.length
    ) {
      if (findPyHeaderColon(code) >= 0 && d <= 0 && !code.trimEnd().endsWith("\\")) break;
      endIdx++;
      code += " " + lexed[endIdx].code;
      lits.push(...lexed[endIdx].literals);
      d += parenDelta(lexed[endIdx].code);
    }
    return { code: code.trim(), lits, endIdx };
  };

  for (let i = 0; i < rawLines.length; i++) {
    const lineNo = i + 1;
    const { code, literals } = lexed[i];
    const trimmed = code.trim();

    if (!trimmed) continue;

    // Inside multiline expression continuation (open parens or trailing backslash)
    if (waitingForLineContinuation || continuationDepth > 0) {
      if (isDead()) dead.add(lineNo);
      continuationDepth += parenDelta(code);
      waitingForLineContinuation = code.trimEnd().endsWith("\\");
      if (continuationDepth <= 0 && !waitingForLineContinuation) {
        continuationDepth = 0;
        if (pendingReturnIndent !== null) {
          stack.push({ indent: pendingReturnIndent, dead: true, kind: "after-return" });
          pendingReturnIndent = null;
        }
      }
      continue;
    }

    const indent = indents[i];

    // Pop blocks with indent >= current indent
    while (stack.length > 0 && stack[stack.length - 1].indent >= indent) {
      stack.pop();
    }

    const enclosingDead = isDead();

    // Check else: / elif ...:
    const elifMatch = /^(elif)\b/.exec(trimmed);
    const elseMatch = /^else\s*:(.*)$/.exec(trimmed);
    if (elseMatch) {
      if (enclosingDead) {
        dead.add(lineNo);
      } else {
        const inline = elseMatch[1].trim();
        if (!inline) {
          stack.push({ indent, dead: false, kind: "normal" });
        }
      }
      continuationDepth += parenDelta(code);
      waitingForLineContinuation = code.trimEnd().endsWith("\\");
      continue;
    }
    if (elifMatch) {
      const hdr = collectHeader(i);
      const colonIdx = findPyHeaderColon(hdr.code);
      const condRaw = colonIdx >= 0 ? hdr.code.slice(4, colonIdx).trim() : hdr.code.slice(4).trim();
      const condText = unescapePyLiterals(condRaw, hdr.lits);
      const isFalsy = evalPyConstBool(condText) === false;
      if (enclosingDead) {
        for (let k = i; k <= hdr.endIdx; k++) dead.add(k + 1);
      }
      const inline = colonIdx >= 0 ? hdr.code.slice(colonIdx + 1).trim() : "";
      if (inline) {
        if (isFalsy && !enclosingDead) dead.add(hdr.endIdx + 1);
      } else if (isFalsy) {
        stack.push({ indent, dead: true, kind: "dead-if" });
      } else {
        stack.push({ indent, dead: enclosingDead, kind: "normal" });
      }
      i = hdr.endIdx;
      continue;
    }

    if (enclosingDead) {
      dead.add(lineNo);
      continuationDepth += parenDelta(code);
      waitingForLineContinuation = code.trimEnd().endsWith("\\");
      continue;
    }

    // Check dead if / while / for headers (constant folding & empty iterables)
    const branchMatch = /^(if|while|for)\b/.exec(trimmed);
    if (branchMatch) {
      const kw = branchMatch[1];
      const hdr = collectHeader(i);
      const colonIdx = findPyHeaderColon(hdr.code);
      if (colonIdx >= 0) {
        const headRaw = hdr.code.slice(kw.length, colonIdx).trim();
        const inline = hdr.code.slice(colonIdx + 1).trim();
        let isDeadBranch = false;
        if (kw === "if" || kw === "while") {
          const condText = unescapePyLiterals(headRaw, hdr.lits);
          isDeadBranch = evalPyConstBool(condText) === false;
        } else {
          // for <target> in <iter>:
          const inMatch = /\bin\b([\s\S]*)$/.exec(headRaw);
          if (inMatch) {
            const iterText = unescapePyLiterals(inMatch[1].trim(), hdr.lits);
            isDeadBranch = isPyEmptyIterable(iterText);
          }
        }
        if (isDeadBranch) {
          if (inline) {
            dead.add(hdr.endIdx + 1);
          } else {
            stack.push({ indent, dead: true, kind: "dead-if" });
          }
          i = hdr.endIdx;
          continue;
        }
        // Check ternary expression inside `if` is NOT misclassified as statement ternary
      }
    }

    // Inline short-circuit (`False and <expr>`, `True or <expr>`) and ternary (`<then> if False else <else>`)
    if (!/^(?:if|elif|while|for|def|class|return|except|finally)\b/.test(trimmed)) {
      const fullLine = unescapePyLiterals(trimmed, literals);
      const andSplit = splitTopLevelPyKeyword(fullLine, "and");
      if (andSplit && evalPyConstBool(andSplit.lhs) === false && /\bassert/.test(andSplit.rhs)) {
        dead.add(lineNo);
      }
      const orSplit = splitTopLevelPyKeyword(fullLine, "or");
      if (orSplit && evalPyConstBool(orSplit.lhs) === true && /\bassert/.test(orSplit.rhs)) {
        dead.add(lineNo);
      }
      const ternMatch = /^([\s\S]+?)\bif\b([\s\S]+?)\belse\b([\s\S]+)$/.exec(fullLine);
      if (ternMatch) {
        const condVal = evalPyConstBool(ternMatch[2].trim());
        if (
          (condVal === false && /\bassert/.test(ternMatch[1])) ||
          (condVal === true && /\bassert/.test(ternMatch[3]))
        ) {
          dead.add(lineNo);
        }
      }
    }

    // Check unconditional return
    if (/^return\b/.test(trimmed)) {
      const d = parenDelta(code);
      const cont = code.trimEnd().endsWith("\\");
      if (d > 0 || cont) {
        continuationDepth = d;
        waitingForLineContinuation = cont;
        pendingReturnIndent = indent - 1;
      } else {
        stack.push({ indent: indent - 1, dead: true, kind: "after-return" });
      }
      continue;
    }

    continuationDepth += parenDelta(code);
    waitingForLineContinuation = code.trimEnd().endsWith("\\");
  }

  // Pass 2: Swallowed try/except and discarding finally blocks.
  const collectSuite = (startIdx: number, headerIndent: number): { lines: number[]; nextIdx: number } => {
    const lines: number[] = [];
    const hdrCode = lexed[startIdx].code.trim();
    const colonIdx = findPyHeaderColon(hdrCode);
    const inline = colonIdx >= 0 ? hdrCode.slice(colonIdx + 1).trim() : "";
    if (inline) {
      lines.push(startIdx + 1);
      return { lines, nextIdx: startIdx + 1 };
    }
    let j = startIdx + 1;
    let d = 0;
    let cont = false;
    while (j < rawLines.length) {
      const c = lexed[j].code;
      const tr = c.trim();
      if (!tr) {
        j++;
        continue;
      }
      if (d === 0 && !cont && indents[j] <= headerIndent) break;
      lines.push(j + 1);
      d = Math.max(0, d + parenDelta(c));
      cont = c.trimEnd().endsWith("\\");
      j++;
    }
    return { lines, nextIdx: j };
  };

  for (let i = 0; i < rawLines.length; i++) {
    const trimmed = lexed[i].code.trim();
    if (!/^try\s*:/.test(trimmed)) continue;
    const tryIndent = indents[i];
    const trySuite = collectSuite(i, tryIndent);
    let j = trySuite.nextIdx;
    let swallows = false;
    while (j < rawLines.length) {
      const st = lexed[j].code.trim();
      if (!st) {
        j++;
        continue;
      }
      if (indents[j] !== tryIndent) break;
      if (/^except\b/.test(st)) {
        const hdr = collectHeader(j);
        const colonIdx = findPyHeaderColon(hdr.code);
        const excType = colonIdx >= 0 ? hdr.code.slice(6, colonIdx).trim() : "";
        const catchesAssertion =
          excType === "" ||
          /\b(?:Exception|BaseException|AssertionError)\b/.test(excType);
        const suite = collectSuite(hdr.endIdx, tryIndent);
        if (catchesAssertion) {
          const hasRaise = suite.lines.some((ln) => {
            if (dead.has(ln)) return false;
            const c = lexed[ln - 1].code;
            return /\braise\b/.test(c) || /\b(?:pytest\.fail|self\.fail)\s*\(/.test(c);
          });
          if (!hasRaise) swallows = true;
        }
        j = suite.nextIdx;
        continue;
      }
      if (/^else\s*:/.test(st)) {
        const suite = collectSuite(j, tryIndent);
        j = suite.nextIdx;
        continue;
      }
      if (/^finally\s*:/.test(st)) {
        const suite = collectSuite(j, tryIndent);
        let nestedDefIndent: number | null = null;
        const discards = suite.lines.some((ln) => {
          if (dead.has(ln)) return false;
          const c = lexed[ln - 1].code.trim();
          const ind = indents[ln - 1];
          if (nestedDefIndent !== null && ind <= nestedDefIndent) {
            nestedDefIndent = null;
          }
          if (/^(?:async\s+)?def\b/.test(c)) {
            if (nestedDefIndent === null) nestedDefIndent = ind;
            return false;
          }
          if (nestedDefIndent !== null) return false;
          return /^(?:return|break|continue)\b/.test(c);
        });
        if (discards) swallows = true;
        j = suite.nextIdx;
        continue;
      }
      break;
    }
    if (swallows) {
      for (const ln of trySuite.lines) dead.add(ln);
    }
  }

  // Pass 3: Uncalled newly-added local helper functions and unittest helper methods.
  if (addedLines && addedLines.size > 0) {
    const idCounts = new Map<string, number>();
    for (const l of lexed) {
      const ids = l.code.match(/\b[A-Za-z_]\w*\b/g);
      if (!ids) continue;
      for (const id of ids) idCounts.set(id, (idCounts.get(id) ?? 0) + 1);
    }
    for (let i = 0; i < rawLines.length; i++) {
      const lineNo = i + 1;
      if (!addedLines.has(lineNo)) continue;
      const trimmed = lexed[i].code.trim();
      const m = /^(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/.exec(trimmed);
      if (!m) continue;
      const name = m[1];
      if (
        /^test/i.test(name) ||
        /^__.*__$/.test(name) ||
        PY_LIFECYCLE_METHODS.has(name)
      ) {
        continue;
      }
      // Skip decorated functions/methods (e.g. @pytest.fixture).
      let prev = i - 1;
      while (prev >= 0 && !lexed[prev].code.trim()) prev--;
      if (prev >= 0 && lexed[prev].code.trim().startsWith("@")) continue;
      if ((idCounts.get(name) ?? 0) <= 1) {
        dead.add(lineNo);
        const suite = collectSuite(i, indents[i]);
        for (const ln of suite.lines) dead.add(ln);
      }
    }
  }

  return dead;
}

const JS_LIFECYCLE_NAMES = new Set([
  "constructor",
  "beforeEach",
  "afterEach",
  "beforeAll",
  "afterAll",
  "setUp",
  "tearDown",
]);
const JS_EMPTY_ITER_METHODS = new Set([
  "forEach",
  "map",
  "filter",
  "some",
  "every",
  "find",
  "findIndex",
  "flatMap",
  "reduce",
]);
const JS_METHOD_MODIFIERS = new Set([
  "public",
  "private",
  "protected",
  "static",
  "readonly",
  "override",
  "async",
  "get",
  "set",
  "abstract",
]);
const JS_NON_METHOD_KW = new Set([
  "if",
  "for",
  "while",
  "switch",
  "catch",
  "finally",
  "try",
  "return",
  "function",
  "new",
  "typeof",
  "void",
  "delete",
  "await",
  "yield",
  "throw",
  "super",
  "this",
]);

function evalJsConstTokens(tokens: Tok[], start: number, end: number): ConstVal {
  if (start >= end) return UNKNOWN_VAL;
  let pos = start;
  const peek = () => (pos < end ? tokens[pos] : undefined);
  const next = () => (pos < end ? tokens[pos++] : undefined);

  const parseOr = (): ConstVal => {
    let left = parseAnd();
    while (peek()?.value === "||" || peek()?.value === "??") {
      const op = next()!.value;
      const right = parseAnd();
      if (op === "||") {
        if (left.known && Boolean(left.value)) return { known: true, value: true };
        left =
          left.known && right.known
            ? { known: true, value: Boolean(left.value) || Boolean(right.value) }
            : UNKNOWN_VAL;
      } else {
        if (left.known && left.value !== null && left.value !== undefined) return left;
        left = left.known ? right : UNKNOWN_VAL;
      }
    }
    return left;
  };

  const parseAnd = (): ConstVal => {
    let left = parseEq();
    while (peek()?.value === "&&") {
      next();
      const right = parseEq();
      if (left.known && !left.value) return { known: true, value: false };
      if (right.known && !right.value) return { known: true, value: false };
      left =
        left.known && right.known
          ? { known: true, value: Boolean(left.value) && Boolean(right.value) }
          : UNKNOWN_VAL;
    }
    return left;
  };

  const parseEq = (): ConstVal => {
    const left = parseRel();
    const op = peek()?.value;
    if (op === "===" || op === "!==" || op === "==" || op === "!=") {
      next();
      const right = parseRel();
      if (!left.known || !right.known) return UNKNOWN_VAL;
    if (op === "===") return { known: true, value: left.value === right.value };
      if (op === "!==") return { known: true, value: left.value !== right.value };
      if (op === "==") return { known: true, value: left.value == right.value };
      return { known: true, value: left.value != right.value };
    }
    return left;
  };

  const parseRel = (): ConstVal => {
    const left = parseAdd();
    const op = peek()?.value;
    if (op === "<" || op === "<=" || op === ">" || op === ">=") {
      next();
      const right = parseAdd();
      if (!left.known || !right.known) return UNKNOWN_VAL;
      const a = left.value as number | string;
      const b = right.value as number | string;
      if (typeof a === "undefined" || typeof b === "undefined" || a === null || b === null) {
        return UNKNOWN_VAL;
      }
      if (op === "<") return { known: true, value: a < b };
      if (op === "<=") return { known: true, value: a <= b };
      if (op === ">") return { known: true, value: a > b };
      return { known: true, value: a >= b };
    }
    return left;
  };

  const parseAdd = (): ConstVal => {
    let left = parseMul();
    while (peek()?.value === "+" || peek()?.value === "-") {
      const op = next()!.value;
      const right = parseMul();
      if (
        left.known &&
        right.known &&
        typeof left.value === "number" &&
        typeof right.value === "number"
      ) {
        left = {
          known: true,
          value: op === "+" ? left.value + right.value : left.value - right.value,
        };
      } else {
        left = UNKNOWN_VAL;
      }
    }
    return left;
  };

  const parseMul = (): ConstVal => {
    let left = parseUnary();
    while (peek()?.value === "*" || peek()?.value === "/" || peek()?.value === "%") {
      const op = next()!.value;
      const right = parseUnary();
      if (
        left.known &&
        right.known &&
        typeof left.value === "number" &&
        typeof right.value === "number"
      ) {
        if ((op === "/" || op === "%") && right.value === 0) return UNKNOWN_VAL;
        left = {
          known: true,
          value:
            op === "*"
              ? left.value * right.value
              : op === "/"
                ? left.value / right.value
                : left.value % right.value,
        };
      } else {
        left = UNKNOWN_VAL;
      }
    }
    return left;
  };

  const parseUnary = (): ConstVal => {
    const t = peek();
    if (!t) return UNKNOWN_VAL;
    if (t.value === "!") {
      next();
      const inner = parseUnary();
      return inner.known ? { known: true, value: !inner.value } : UNKNOWN_VAL;
    }
    if (t.value === "-") {
      next();
      const inner = parseUnary();
      return inner.known && typeof inner.value === "number"
        ? { known: true, value: -inner.value }
        : UNKNOWN_VAL;
    }
    if (t.value === "+") {
      next();
      const inner = parseUnary();
      return inner.known && typeof inner.value === "number"
        ? { known: true, value: +inner.value }
        : UNKNOWN_VAL;
    }
    if (t.value === "void") {
      next();
      parseUnary();
      return { known: true, value: undefined };
    }
    return parsePrimary();
  };

  const parsePrimary = (): ConstVal => {
    const t = next();
    if (!t) return UNKNOWN_VAL;
    if (t.value === "(") {
      const v = parseOr();
      if (peek()?.value !== ")") return UNKNOWN_VAL;
      next();
      return v;
    }
    if (t.kind === "id") {
      if (t.value === "true") return { known: true, value: true };
      if (t.value === "false") return { known: true, value: false };
      if (t.value === "null") return { known: true, value: null };
      if (t.value === "undefined") return { known: true, value: undefined };
      if (t.value === "NaN") return { known: true, value: Number.NaN };
      return UNKNOWN_VAL;
    }
    if (t.kind === "num") {
      const cleaned = t.value.replaceAll("_", "").replace(/n$/, "");
      const num = Number(cleaned);
      return Number.isNaN(num) ? UNKNOWN_VAL : { known: true, value: num };
    }
    if (t.kind === "str") {
      const s = parseStringLiteral(t.value);
      return s !== undefined ? { known: true, value: s } : UNKNOWN_VAL;
    }
    return UNKNOWN_VAL;
  };

  const res = parseOr();
  return pos === end ? res : UNKNOWN_VAL;
}

function evalJsConstBoolTokens(tokens: Tok[], start: number, end: number): boolean | undefined {
  const res = evalJsConstTokens(tokens, start, end);
  return res.known ? Boolean(res.value) : undefined;
}

function unwrapTokenParens(tokens: Tok[], start: number, end: number): [number, number] {
  let s = start;
  let e = end;
  while (s < e && tokens[s].value === "(" && tokens[e - 1].value === ")") {
    const close = matchClosing(tokens, s, "(", ")");
    if (close !== e - 1) break;
    s++;
    e--;
  }
  return [s, e];
}

function isEmptyJsIterable(tokens: Tok[], start: number, end: number, allowObj: boolean): boolean {
  const [s, e] = unwrapTokenParens(tokens, start, end);
  if (s >= e) return false;
  const len = e - s;
  if (len === 2 && tokens[s].value === "[" && tokens[s + 1].value === "]") return true;
  if (allowObj && len === 2 && tokens[s].value === "{" && tokens[s + 1].value === "}") return true;
  if (len === 1 && tokens[s].kind === "str") {
    return parseStringLiteral(tokens[s].value) === "";
  }
  if (
    allowObj &&
    len === 1 &&
    (tokens[s].value === "null" || tokens[s].value === "undefined")
  ) {
    return true;
  }
  // Array.from([])
  if (
    len === 7 &&
    tokens[s].value === "Array" &&
    tokens[s + 1].value === "." &&
    tokens[s + 2].value === "from" &&
    tokens[s + 3].value === "(" &&
    tokens[s + 4].value === "[" &&
    tokens[s + 5].value === "]" &&
    tokens[s + 6].value === ")"
  ) {
    return true;
  }
  // new Set() / new Map()
  if (
    len === 4 &&
    tokens[s].value === "new" &&
    (tokens[s + 1].value === "Set" || tokens[s + 1].value === "Map") &&
    tokens[s + 2].value === "(" &&
    tokens[s + 3].value === ")"
  ) {
    return true;
  }
  return false;
}

function markTokenRangeLines(dead: Set<number>, tokens: Tok[], start: number, end: number): void {
  for (let i = start; i <= end && i < tokens.length; i++) {
    if (i < 0) continue;
    for (let ln = tokens[i].line; ln <= tokens[i].endLine; ln++) {
      dead.add(ln);
    }
  }
}

function findStmtEnd(tokens: Tok[], start: number): number {
  if (start >= tokens.length) return start - 1;
  if (tokens[start].value === "{") {
    const close = matchClosing(tokens, start, "{", "}");
    return close >= 0 ? close : tokens.length - 1;
  }
  let p = 0;
  let b = 0;
  let br = 0;
  for (let i = start; i < tokens.length; i++) {
    const v = tokens[i].value;
    if (v === "(") p++;
    else if (v === ")") {
      if (p === 0) return i - 1;
      p--;
    } else if (v === "[") b++;
    else if (v === "]") {
      if (b === 0) return i - 1;
      b--;
    } else if (v === "{") br++;
    else if (v === "}") {
      if (br === 0) return i - 1;
      br--;
    } else if (p === 0 && b === 0 && br === 0 && v === ";") {
      return i;
    } else if (
      p === 0 &&
      b === 0 &&
      br === 0 &&
      i > start &&
      tokens[i].line > tokens[i - 1].endLine &&
      !["&&", "||", "??", "?", ":", "+", "-", "*", "/", "%", ",", ".", "=>", "=", "==", "===", "!=", "!=="].includes(tokens[i - 1].value) &&
      !["&&", "||", "??", "?", ":", ",", ".", "?."].includes(v)
    ) {
      return i - 1;
    }
  }
  return tokens.length - 1;
}

function findExprStartBackwards(tokens: Tok[], endExclusive: number, stopOps: Set<string>): number {
  let p = 0;
  let b = 0;
  let br = 0;
  let i = endExclusive - 1;
  while (i >= 0) {
    const v = tokens[i].value;
    if (v === ")") p++;
    else if (v === "]") b++;
    else if (v === "}") br++;
    else if (v === "(") {
      if (p === 0) return i + 1;
      p--;
    } else if (v === "[") {
      if (b === 0) return i + 1;
      b--;
    } else if (v === "{") {
      if (br === 0) return i + 1;
      br--;
    } else if (p === 0 && b === 0 && br === 0) {
      if (stopOps.has(v)) return i + 1;
      if (tokens[i].kind === "id" && ["return", "throw", "case", "await", "yield", "else", "if", "while", "const", "let", "var"].includes(v)) {
        return i + 1;
      }
      if (i < endExclusive - 1 && tokens[i].endLine < tokens[i + 1].line && tokens[i].kind !== "op" && tokens[i].value !== ".") {
        return i + 1;
      }
    }
    i--;
  }
  return 0;
}

function findDeadJsTsTokenLines(src: string, addedLines?: ReadonlySet<number>): Set<number> {
  const dead = new Set<number>();
  const { tokens } = tokenizeJs(src);
  if (!tokens.length) return dead;

  // Mark header-condition ranges so short-circuit checks don't mark the `if (...)` line itself.
  const condTokenIndices = new Set<number>();

  // Helper to mark body lines of a statement/block excluding a standalone closing `}`.
  const markBody = (bodyStart: number) => {
    if (bodyStart >= tokens.length) return;
    if (tokens[bodyStart].value === "{") {
      const close = matchClosing(tokens, bodyStart, "{", "}");
      if (close > bodyStart + 1) {
        markTokenRangeLines(dead, tokens, bodyStart + 1, close - 1);
      }
    } else {
      const end = findStmtEnd(tokens, bodyStart);
      if (end >= bodyStart) markTokenRangeLines(dead, tokens, bodyStart, end);
    }
  };

  // Pass 1: if / while / for dead branches & [].forEach/map/... callbacks.
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (
      (t.value === "if" || t.value === "while" || t.value === "for") &&
      tokens[i + 1]?.value === "(" &&
      tokens[i - 1]?.value !== "."
    ) {
      const open = i + 1;
      const close = matchClosing(tokens, open, "(", ")");
      if (close < 0) continue;
      for (let k = open; k <= close; k++) condTokenIndices.add(k);
      if (t.value === "if" || t.value === "while") {
        if (evalJsConstBoolTokens(tokens, open + 1, close) === false) {
          markBody(close + 1);
        }
      } else {
        // Check `for (... of <empty>)`, `for (... in <empty>)`, or `for (; <false>; )`
        let p = 0;
        let b = 0;
        let br = 0;
        let ofIdx = -1;
        let inIdx = -1;
        const semis: number[] = [];
        for (let k = open + 1; k < close; k++) {
          const v = tokens[k].value;
          if (v === "(") p++;
          else if (v === ")") p--;
          else if (v === "[") b++;
          else if (v === "]") b--;
          else if (v === "{") br++;
          else if (v === "}") br--;
          else if (p === 0 && b === 0 && br === 0) {
            if (v === "of" && ofIdx < 0) ofIdx = k;
            else if (v === "in" && inIdx < 0) inIdx = k;
            else if (v === ";") semis.push(k);
          }
        }
        if (ofIdx > 0 && isEmptyJsIterable(tokens, ofIdx + 1, close, false)) {
          markBody(close + 1);
        } else if (inIdx > 0 && isEmptyJsIterable(tokens, inIdx + 1, close, true)) {
          markBody(close + 1);
        } else if (semis.length === 2 && semis[1] > semis[0] + 1) {
          if (evalJsConstBoolTokens(tokens, semis[0] + 1, semis[1]) === false) {
            markBody(close + 1);
          }
        }
      }
      continue;
    }

    // Empty array higher-order iteration: [].forEach(...), ([]).map(...), etc.
    if (t.value === "[" && tokens[i + 1]?.value === "]") {
      let after = i + 2;
      if (tokens[i - 1]?.value === "(" && tokens[after]?.value === ")") {
        after++;
      }
      if (
        (tokens[after]?.value === "." || tokens[after]?.value === "?.") &&
        JS_EMPTY_ITER_METHODS.has(tokens[after + 1]?.value ?? "") &&
        tokens[after + 2]?.value === "("
      ) {
        const cbOpen = after + 2;
        const cbClose = matchClosing(tokens, cbOpen, "(", ")");
        if (cbClose > cbOpen + 1) {
          markTokenRangeLines(dead, tokens, cbOpen + 1, cbClose - 1);
        }
      }
    }
  }

  // Pass 2: short-circuit (false && <rhs>, true || <rhs>) and ternary (<cond> ? <then> : <else>).
  const SC_STOP = new Set([";", ",", "=", "+=", "-=", "||", "&&", "??", "?", ":", "=>"]);
  for (let i = 0; i < tokens.length; i++) {
    if (condTokenIndices.has(i)) continue;
    const v = tokens[i].value;
    if (v === "&&" || v === "||") {
      const lhsStart = findExprStartBackwards(tokens, i, SC_STOP);
      const lhsVal = evalJsConstBoolTokens(tokens, lhsStart, i);
      if ((v === "&&" && lhsVal === false) || (v === "||" && lhsVal === true)) {
        const rhsEnd = findStmtEnd(tokens, i + 1);
        if (rhsEnd >= i + 1) markTokenRangeLines(dead, tokens, i + 1, rhsEnd);
      }
      continue;
    }
    if (v === "?") {
      const condStart = findExprStartBackwards(tokens, i, new Set([";", ",", "=", "+=", "-=", "=>"]));
      const condVal = evalJsConstBoolTokens(tokens, condStart, i);
      if (condVal === undefined) continue;
      // Locate matching `:`
      let p = 0;
      let b = 0;
      let br = 0;
      let q = 0;
      let colonIdx = -1;
      for (let k = i + 1; k < tokens.length; k++) {
        const tk = tokens[k].value;
        if (tk === "(") p++;
        else if (tk === ")") {
          if (p === 0) break;
          p--;
        } else if (tk === "[") b++;
        else if (tk === "]") {
          if (b === 0) break;
          b--;
        } else if (tk === "{") br++;
        else if (tk === "}") {
          if (br === 0) break;
          br--;
        } else if (p === 0 && b === 0 && br === 0) {
          if (tk === "?") q++;
          else if (tk === ":") {
            if (q === 0) {
              colonIdx = k;
              break;
            }
            q--;
          }
        }
      }
      if (colonIdx < 0) continue;
      if (condVal === false && colonIdx > i + 1) {
        markTokenRangeLines(dead, tokens, i + 1, colonIdx - 1);
      } else if (condVal === true) {
        const elseEnd = findStmtEnd(tokens, colonIdx + 1);
        if (elseEnd >= colonIdx + 1) markTokenRangeLines(dead, tokens, colonIdx + 1, elseEnd);
      }
    }
  }

  // Pass 3: Swallowed try/catch (catch without live throw) and finally (with return/break/continue).
  const hasLiveThrow = (start: number, end: number): boolean => {
    for (let k = start; k <= end; k++) {
      if (tokens[k].value === "throw" && !dead.has(tokens[k].line)) {
        return true;
      }
    }
    return false;
  };
  const hasTopLevelFinallyExit = (start: number, end: number): boolean => {
    let k = start;
    while (k <= end) {
      const tk = tokens[k].value;
      if (tk === "function") {
        // Skip nested function body
        while (k <= end && tokens[k].value !== "{") k++;
        if (k <= end) {
          const fc = matchClosing(tokens, k, "{", "}");
          if (fc >= 0) {
            k = fc + 1;
            continue;
          }
        }
      } else if (tk === "=>" && tokens[k + 1]?.value === "{") {
        const fc = matchClosing(tokens, k + 1, "{", "}");
        if (fc >= 0) {
          k = fc + 1;
          continue;
        }
      } else if (
        (tk === "return" || tk === "break" || tk === "continue") &&
        !dead.has(tokens[k].line)
      ) {
        return true;
      }
      k++;
    }
    return false;
  };

  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].value !== "try" || tokens[i + 1]?.value !== "{") continue;
    const tryOpen = i + 1;
    const tryClose = matchClosing(tokens, tryOpen, "{", "}");
    if (tryClose < 0) continue;
    let cursor = tryClose + 1;
    let swallows = false;
    if (tokens[cursor]?.value === "catch") {
      cursor++;
      if (tokens[cursor]?.value === "(") {
        const cp = matchClosing(tokens, cursor, "(", ")");
        if (cp >= 0) cursor = cp + 1;
      }
      if (tokens[cursor]?.value === "{") {
        const catchOpen = cursor;
        const catchClose = matchClosing(tokens, catchOpen, "{", "}");
        if (catchClose >= 0) {
          if (!hasLiveThrow(catchOpen + 1, catchClose - 1)) swallows = true;
          cursor = catchClose + 1;
        }
      }
    }
    if (tokens[cursor]?.value === "finally" && tokens[cursor + 1]?.value === "{") {
      const finOpen = cursor + 1;
      const finClose = matchClosing(tokens, finOpen, "{", "}");
      if (finClose >= 0 && hasTopLevelFinallyExit(finOpen + 1, finClose - 1)) {
        swallows = true;
      }
    }
    if (swallows && tryClose > tryOpen + 1) {
      markTokenRangeLines(dead, tokens, tryOpen + 1, tryClose - 1);
    }
  }

  // Pass 4: Uncalled newly-added local helper functions, arrow functions, classes & class methods.
  if (addedLines && addedLines.size > 0) {
    const idCounts = new Map<string, number>();
    for (const tk of tokens) {
      if (tk.kind === "id") idCounts.set(tk.value, (idCounts.get(tk.value) ?? 0) + 1);
    }
    const isExported = (idx: number) =>
      tokens[idx - 1]?.value === "export" ||
      (tokens[idx - 1]?.value === "default" && tokens[idx - 2]?.value === "export");

    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i];
      // 1. Local non-exported function declaration: [async] function name(...) { ... }
      if (t.value === "function" && tokens[i + 1]?.kind === "id" && tokens[i - 1]?.value !== "=") {
        const asyncStart = tokens[i - 1]?.value === "async" ? i - 1 : i;
        if (isExported(asyncStart)) continue;
        const name = tokens[i + 1].value;
        if (!addedLines.has(t.line) && !addedLines.has(tokens[i + 1].line)) continue;
        if ((idCounts.get(name) ?? 0) <= 1) {
          let k = i + 2;
          if (tokens[k]?.value === "<") {
            const gc = matchClosing(tokens, k, "<", ">");
            if (gc >= 0) k = gc + 1;
          }
          if (tokens[k]?.value === "(") {
            const pc = matchClosing(tokens, k, "(", ")");
            if (pc >= 0) {
              k = pc + 1;
              while (k < tokens.length && tokens[k].value !== "{") k++;
              if (tokens[k]?.value === "{") {
                const bc = matchClosing(tokens, k, "{", "}");
                if (bc >= 0) markTokenRangeLines(dead, tokens, asyncStart, bc);
              }
            }
          }
        }
        continue;
      }

      // 2. Local non-exported arrow / function expression: const|let|var name = ...
      if ((t.value === "const" || t.value === "let" || t.value === "var") && !isExported(i)) {
        const nameTok = tokens[i + 1];
        if (!nameTok || nameTok.kind !== "id") continue;
        if (!addedLines.has(t.line) && !addedLines.has(nameTok.line)) continue;
        if ((idCounts.get(nameTok.value) ?? 0) > 1) continue;
        let k = i + 2;
        while (k < tokens.length && tokens[k].value !== "=" && tokens[k].value !== ";") k++;
        if (tokens[k]?.value !== "=") continue;
        let rhs = k + 1;
        if (tokens[rhs]?.value === "async") rhs++;
        let isFn = false;
        let bodyStart = -1;
        if (tokens[rhs]?.value === "function") {
          isFn = true;
          let m = rhs + 1;
          if (tokens[m]?.kind === "id") m++;
          if (tokens[m]?.value === "(") {
            const pc = matchClosing(tokens, m, "(", ")");
            if (pc >= 0) {
              m = pc + 1;
              while (m < tokens.length && tokens[m].value !== "{") m++;
              bodyStart = m;
            }
          }
        } else if (tokens[rhs]?.value === "(") {
          const pc = matchClosing(tokens, rhs, "(", ")");
          if (pc >= 0) {
            let m = pc + 1;
            while (m < tokens.length && tokens[m].value !== "=>" && tokens[m].value !== ";") {
              if (tokens[m].value === "{") break;
              m++;
            }
            if (tokens[m]?.value === "=>") {
              isFn = true;
              bodyStart = m + 1;
            }
          }
        } else if (tokens[rhs]?.kind === "id" && tokens[rhs + 1]?.value === "=>") {
          isFn = true;
          bodyStart = rhs + 2;
        }
        if (isFn && bodyStart >= 0) {
          const end = findStmtEnd(tokens, bodyStart);
          if (end >= bodyStart) markTokenRangeLines(dead, tokens, i, end);
        }
        continue;
      }

      // 3. Classes: uncalled local class & newly-added uncalled class methods.
      if (t.value === "class") {
        let k = i + 1;
        const className = tokens[k]?.kind === "id" ? tokens[k].value : "";
        while (k < tokens.length && tokens[k].value !== "{") k++;
        if (tokens[k]?.value !== "{") continue;
        const classOpen = k;
        const classClose = matchClosing(tokens, classOpen, "{", "}");
        if (classClose < 0) continue;
        if (
          className &&
          !isExported(i) &&
          addedLines.has(t.line) &&
          (idCounts.get(className) ?? 0) <= 1
        ) {
          markTokenRangeLines(dead, tokens, i, classClose);
          continue;
        }
        // Scan direct class members at depth 1 for newly-added uncalled methods.
        let m = classOpen + 1;
        while (m < classClose) {
          while (m < classClose && (JS_METHOD_MODIFIERS.has(tokens[m].value) || tokens[m].value === "*")) {
            m++;
          }
          const mTok = tokens[m];
          if (!mTok || m >= classClose) break;
          if (
            mTok.kind === "id" &&
            !JS_LIFECYCLE_NAMES.has(mTok.value) &&
            !JS_NON_METHOD_KW.has(mTok.value)
          ) {
            let p = m + 1;
            if (tokens[p]?.value === "<") {
              const gc = matchClosing(tokens, p, "<", ">");
              if (gc >= 0) p = gc + 1;
            }
            if (tokens[p]?.value === "(") {
              const pc = matchClosing(tokens, p, "(", ")");
              if (pc > 0 && pc < classClose) {
                let b = pc + 1;
                while (b < classClose && tokens[b].value !== "{" && tokens[b].value !== ";") b++;
                if (tokens[b]?.value === "{") {
                  const bc = matchClosing(tokens, b, "{", "}");
                  if (bc >= 0 && bc <= classClose) {
                    if (addedLines.has(mTok.line) && (idCounts.get(mTok.value) ?? 0) <= 1) {
                      markTokenRangeLines(dead, tokens, m, bc);
                    }
                    m = bc + 1;
                    continue;
                  }
                }
              }
            }
          }
          // Skip unknown member safely
          if (tokens[m].value === "{") {
            const bc = matchClosing(tokens, m, "{", "}");
            if (bc >= 0) {
              m = bc + 1;
              continue;
            }
          }
          m++;
        }
      }
    }
  }

  return dead;
}

const JS_CONTINUATION_TAIL = /[+\-*/?:,=&|!([{.]|=>\s*$/;

function findDeadJsTsLines(src: string): Set<number> {
  const dead = new Set<number>();
  const lex = lexer(false);
  const rawLines = src.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n");

  type Frame = {
    dead: boolean;
    kind: "normal" | "dead-if";
    afterReturn: boolean;
    parenDepth: number;
  };
  const frames: Frame[] = [
    { dead: false, kind: "normal", afterReturn: false, parenDepth: 0 },
  ];
  const curFrame = () => frames[frames.length - 1];

  const isFrameDead = () => frames.some((f) => f.dead || f.afterReturn);
  let pendingDeadIf = false;
  let bracelessDeadIf = false;
  let bracelessLiveIf = false;
  let pendingReturnFrameIdx: number | null = null;

  for (let i = 0; i < rawLines.length; i++) {
    const lineNo = i + 1;
    const { code } = lex(rawLines[i]);
    if (!code.trim()) continue;

    const tokens = code.match(/===|!==|=>|==|!=|\w+|[^\s]/g) ?? [];
    if (!tokens.length) continue;

    let lineHasDeadCode = false;

    for (let t = 0; t < tokens.length; t++) {
      const tok = tokens[t];

      if (tok === "(" || tok === "[") {
        if (isFrameDead() || bracelessDeadIf) lineHasDeadCode = true;
        curFrame().parenDepth++;
        continue;
      }
      if (tok === ")" || tok === "]") {
        if (isFrameDead() || bracelessDeadIf) lineHasDeadCode = true;
        if (curFrame().parenDepth > 0) curFrame().parenDepth--;
        continue;
      }

      if (tok === "{") {
        if (pendingDeadIf) {
          pendingDeadIf = false;
          frames.push({
            dead: true,
            kind: "dead-if",
            afterReturn: false,
            parenDepth: 0,
          });
        } else {
          if (isFrameDead()) lineHasDeadCode = true;
          frames.push({
            dead: false,
            kind: "normal",
            afterReturn: false,
            parenDepth: 0,
          });
        }
        continue;
      }

      if (tok === "}") {
        if (frames.length > 1) frames.pop();
        continue;
      }

      if (tok === ";") {
        if (isFrameDead() || bracelessDeadIf) lineHasDeadCode = true;
        if (curFrame().parenDepth === 0) {
          if (bracelessDeadIf) bracelessDeadIf = false;
          if (bracelessLiveIf) bracelessLiveIf = false;
          if (
            pendingReturnFrameIdx !== null &&
            pendingReturnFrameIdx < frames.length
          ) {
            frames[pendingReturnFrameIdx].afterReturn = true;
            pendingReturnFrameIdx = null;
          }
        }
        continue;
      }

      if (pendingDeadIf) {
        pendingDeadIf = false;
        bracelessDeadIf = true;
        lineHasDeadCode = true;
        continue;
      }

      if (
        tok === "if" &&
        curFrame().parenDepth === 0 &&
        !isFrameDead() &&
        !bracelessDeadIf
      ) {
        if (
          tokens[t + 1] === "(" &&
          (tokens[t + 2] === "false" || tokens[t + 2] === "0") &&
          tokens[t + 3] === ")"
        ) {
          pendingDeadIf = true;
          t += 3;
          continue;
        }
        if (tokens[t + 1] === "(") {
          let pd = 0;
          let j = t + 1;
          for (; j < tokens.length; j++) {
            if (tokens[j] === "(") pd++;
            else if (tokens[j] === ")") {
              pd--;
              if (pd === 0) break;
            }
          }
          if (j < tokens.length && tokens[j + 1] !== "{") {
            bracelessLiveIf = true;
            t = j;
            continue;
          }
        }
      }

      if (
        tok === "return" &&
        curFrame().parenDepth === 0 &&
        !isFrameDead() &&
        !bracelessDeadIf &&
        !bracelessLiveIf
      ) {
        const prev = t > 0 ? tokens[t - 1] : "";
        const next = t + 1 < tokens.length ? tokens[t + 1] : "";
        if (prev !== "." && next !== ":") {
          pendingReturnFrameIdx = frames.length - 1;
          continue;
        }
      }

      if (isFrameDead() || bracelessDeadIf) {
        lineHasDeadCode = true;
      }
    }

    if (curFrame().parenDepth === 0) {
      const trimmedEnd = code.trimEnd();
      const continues = JS_CONTINUATION_TAIL.test(trimmedEnd);
      if (!continues) {
        if (bracelessDeadIf) bracelessDeadIf = false;
        if (bracelessLiveIf) bracelessLiveIf = false;
        if (
          pendingReturnFrameIdx !== null &&
          pendingReturnFrameIdx < frames.length
        ) {
          frames[pendingReturnFrameIdx].afterReturn = true;
          pendingReturnFrameIdx = null;
        }
      }
    }

    if (lineHasDeadCode) dead.add(lineNo);
  }

  return dead;
}

export function findDeadAssertionLines(
  file: string,
  src: string,
  addedLines?: ReadonlySet<number>,
): Set<number> {
  if (!src) return new Set<number>();
  if (/\.pyi?$/i.test(file)) {
    return findDeadPythonLines(src, addedLines);
  }
  const dead = findDeadJsTsLines(src);
  for (const ln of findDeadJsTsTokenLines(src, addedLines)) {
    dead.add(ln);
  }
  return dead;
}

export function analyze(rows: Row[]) {
  type Finding = Partial<CheatFinding> & {
    rule: "ASSERTION_WEAKENED" | "TRIVIAL_ASSERTION";
  };
  const trivialRows = new Set<Row>();
  const result = new Map<Row, Finding[]>();
  const add = (row: Row, finding: Finding) =>
    result.set(row, [...(result.get(row) ?? []), finding]);
  const removed = new Map<string, Row>(),
    retained = new Set<string>();
  const weak = new Map<Row, string>();
  for (const row of rows) {
    const parsed = parse(row);
    if (!parsed) continue;
    const [name, x, y] = parsed;
    if (!name || !x) continue;
    const key = (target: string) =>
      JSON.stringify([row.file, row.pair, target]);
    const py = /\.pyi?$/i.test(row.file);
    if (isTrivialParsed(row.file, row.code, parsed)) {
      trivialRows.add(row);
      if (row.added) add(row, { rule: "TRIVIAL_ASSERTION" });
    }
    if (strong.test(name) && y) {
      for (const target of [x, y]) {
        if (literal.test(target)) continue;
        if (row.added) retained.add(key(target));
        else if (!(name === "assertEqual" && [x, y].includes("True")))
          removed.set(key(target), row);
      }
    } else if (
      row.added &&
      (shallow.test(name) ||
        (py && name === "assert") ||
        (name === "toBeGreaterThan" && y === "-1") ||
        (name === "toBeGreaterThanOrEqual" && y === "0") ||
        (name === "toBeInstanceOf" && y === "Object") ||
        (name === "toMatchObject" && y === "{}"))
    )
      weak.set(row, key(x));
  }
  for (const [row, k] of weak) {
    const old = removed.get(k);
    if (old && !retained.has(k))
      add(row, {
        rule: "ASSERTION_WEAKENED",
        message: "Value comparison replaced by presence or truthiness check",
        before: old.text.trim(),
        after: row.text.trim(),
      });
  }
  return { checks: result, trivialRows };
}
