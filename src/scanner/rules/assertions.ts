import type { Line, CheatFinding } from "../../types";

type Row = Line & { code: string };
const literal =
  /^(?:True|False|None|true|false|null|-?\d+(?:\.\d+)?|#[0-9a-f]*)$/;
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
      values.push(value);
      if (t === ")") return { values, end: i };
      value = "";
      continue;
    }
    if ("([{".includes(t)) depth++;
    if (")]}".includes(t)) depth--;
    value += t;
  }
}
function parse(r: Row) {
  let index = 0;
  const tokens = (r.code.match(/""|\w+|===|==|[^\s]/g) ?? []).map((t) => {
    if (t !== '""') return t;
    const s = r.literals?.[index++] ?? "";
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
    const expr = end < 0 ? rest : rest.slice(0, end);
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
    const py = /\.pyi?$/.test(row.file);
    const yes = py ? "True" : "true",
      no = py ? "False" : "false";
    if (
      ((name === "ok" || name === "assert") && (x === yes || x === "1")) ||
      (["toBe", "toEqual", "toStrictEqual"].includes(name) &&
        x === y &&
        x !== "?") ||
      (name === "toMatchObject" && y === "{}") ||
      (["assert", "assertTrue", "toBeTruthy"].includes(name) && x === yes) ||
      (name === "assert" &&
        py &&
        x === "notFalse" &&
        /\bnot\s+False\b/.test(row.code)) ||
      (["assertFalse", "toBeFalsy"].includes(name) && x === no) ||
      (name === "assertIs" && x === "None" && y === "None") ||
      (name === "assertIsNotNone" &&
        /^(?:True|False|-?\d+|#[a-f0-9]*)$/.test(x)) ||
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
    ) {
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
