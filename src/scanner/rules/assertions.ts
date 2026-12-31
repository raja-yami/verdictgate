import type { Line, CheatFinding } from "../../types";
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

function findDeadPythonLines(src: string): Set<number> {
  const dead = new Set<number>();
  const lex = lexer(true);
  const rawLines = src.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n");

  type Frame = { indent: number; dead: boolean; kind: "normal" | "dead-if" | "after-return" };
  const stack: Frame[] = [];
  const isDead = () => stack.some((f) => f.dead);

  let continuationDepth = 0;
  let pendingReturnIndent: number | null = null;
  let waitingForLineContinuation = false;

  for (let i = 0; i < rawLines.length; i++) {
    const lineNo = i + 1;
    const raw = rawLines[i];
    const { code } = lex(raw);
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
          // Return expression just finished; mark this block level as after-return
          stack.push({ indent: pendingReturnIndent, dead: true, kind: "after-return" });
          pendingReturnIndent = null;
        }
      }
      continue;
    }

    const indent = raw.match(/^[ \t]*/)?.[0].replace(/\t/g, "    ").length ?? 0;

    // Pop blocks with indent >= current indent
    while (stack.length > 0 && stack[stack.length - 1].indent >= indent) {
      stack.pop();
    }

    const enclosingDead = isDead();

    // Check else: / elif ...:
    const elifMatch = /^(elif)\b\s*(.*)$/.exec(trimmed);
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
      const condPart = elifMatch[2].split(":")[0]?.trim() ?? "";
      const isFalsy = /^(?:False|0|\(\s*(?:False|0)\s*\))$/.test(condPart);
      if (enclosingDead) {
        dead.add(lineNo);
      }
      const colonIdx = trimmed.indexOf(":");
      const inline = colonIdx >= 0 ? trimmed.slice(colonIdx + 1).trim() : "";
      if (inline) {
        if (isFalsy && !enclosingDead) dead.add(lineNo);
      } else if (isFalsy) {
        stack.push({ indent, dead: true, kind: "dead-if" });
      } else {
        stack.push({ indent, dead: enclosingDead, kind: "normal" });
      }
      continuationDepth += parenDelta(code);
      waitingForLineContinuation = code.trimEnd().endsWith("\\");
      continue;
    }

    if (enclosingDead) {
      dead.add(lineNo);
      // Still track nested dead-if / normal headers? Not strictly necessary since enclosingDead already covers them.
      continuationDepth += parenDelta(code);
      waitingForLineContinuation = code.trimEnd().endsWith("\\");
      continue;
    }

    // Check if False: / if 0:
    const deadIfMatch = /^if\s+(?:False|0|\(\s*(?:False|0)\s*\))\s*:(.*)$/.exec(trimmed);
    if (deadIfMatch) {
      const inline = deadIfMatch[1].trim();
      if (inline) {
        dead.add(lineNo);
      } else {
        stack.push({ indent, dead: true, kind: "dead-if" });
      }
      continuationDepth += parenDelta(code);
      waitingForLineContinuation = code.trimEnd().endsWith("\\");
      continue;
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
        // Everything following in the SAME block (indent >= this line's indent) is dead
        // Using indent - 1 so dedent to parent pops it, while sibling lines stay dead!
        stack.push({ indent: indent - 1, dead: true, kind: "after-return" });
      }
      continue;
    }

    // Regular statement
    continuationDepth += parenDelta(code);
    waitingForLineContinuation = code.trimEnd().endsWith("\\");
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

    // Tokenize line code preserving delimiters and words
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
        const closingFrame = frames.length > 1 ? frames.pop() : undefined;
        // If this closing brace ends a dead-if block, don't mark the line dead just for '}'
        if (closingFrame && closingFrame.kind === "normal" && isFrameDead()) {
          // Closing a nested block inside an outer dead block
        }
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

      // If we are waiting for the body of `if (false)` / `if (0)`
      if (pendingDeadIf) {
        pendingDeadIf = false;
        bracelessDeadIf = true;
        lineHasDeadCode = true;
        continue;
      }

      // Detect `if (false)` / `if (0)` or live braceless `if (...)`
      if (
        tok === "if" &&
        curFrame().parenDepth === 0 &&
        !isFrameDead() &&
        !bracelessDeadIf
      ) {
        // Look ahead for `( false )` or `( 0 )`
        if (
          tokens[t + 1] === "(" &&
          (tokens[t + 2] === "false" || tokens[t + 2] === "0") &&
          tokens[t + 3] === ")"
        ) {
          pendingDeadIf = true;
          t += 3;
          continue;
        }
        // Track braceless live `if (...) <stmt>` so `if (cond) return;` does not kill siblings.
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

      // Detect unconditional `return` statement start when currently live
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

      // Any other non-whitespace token
      if (isFrameDead() || bracelessDeadIf) {
        lineHasDeadCode = true;
      }
    }

    // End of line handling (ASI / braceless if)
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

export function findDeadAssertionLines(file: string, src: string): Set<number> {
  if (!src) return new Set<number>();
  return /\.pyi?$/i.test(file)
    ? findDeadPythonLines(src)
    : findDeadJsTsLines(src);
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
