import { validateConfigData } from "../../config";
import { registry, configuration } from "../registry";
export function weakened(
  file: string,
  text: string,
  added: boolean,
  other: string,
) {
  if (!configuration.test(file)) return false;
  const normal = (s: string) => s.replace(/[\s"',{};]/g, "");
  if (normal(text) && normal(other).includes(normal(text))) return false;
  if (/(?:^|\/)tsconfig[^/]*\.json$/i.test(file)) {
    const value = normal(text);
    if (added)
      return /(?:strict\w*|noImplicitAny):false|skipLibCheck:true/.test(value);
    return /strict:true/.test(value) && !normal(other).includes("strict:true");
  }
  if (file.endsWith("package.json"))
    return (
      added &&
      /"(?:test|lint|typecheck)"\s*:\s*"\s*(?:echo\b[^"&|;]*|true|exit\s+0)\s*"/i.test(
        text,
      )
    );
  return (
    added &&
    (/:\s*(?:['"]off['"]|0\b)/.test(text) ||
      /\b(?:passWithNoTests|ignore_errors)\s*[:=]\s*true/i.test(text))
  );
}
export function noopChanges(before: string, after: string): string[] {
  try {
    const old = JSON.parse(before || "{}").scripts ?? {};
    const next = JSON.parse(after || "{}").scripts ?? {};
    return ["test", "typecheck", "lint", "check"].filter(
      (k) =>
        (k in old && !(k in next)) ||
        (typeof next[k] === "string" &&
          old[k] !== next[k] &&
          suspectScript(next[k], old[k], { allowInitialTestFile: !(k in old) })),
    );
  } catch (error) {
    throw Error("Cannot compare package.json scripts: " + String(error));
  }
}

const SHELL_BIN_RE =
  /^(?:.*[\\/])?(sh|bash|dash|zsh|ksh|ash|cmd(?:\.exe)?|powershell(?:\.exe)?|pwsh(?:\.exe)?)$/i;
const TEST_FILE_ARG_RE =
  /(?:^|[\\/])(?:test_[\w.-]+\.py|[\w.-]+_test\.(?:py|go)|[\w.-]+\.(?:test|spec)\.[cm]?[jt]sx?)$/i;
const NOOP_SEG_RE =
  /^(?:echo(?:\s.*)?|printf(?:\s.*)?|(?:\/usr)?\/bin\/true|true|exit(?:\s+\/b)?\s+0|:|rem(?:\s.*)?)$/i;
const NON_ZERO_EXIT_RE = /^exit(?:\s+\/b)?\s+[1-9]\d*$/i;
const RUNNER_NAMES = new Set([
  "vitest",
  "jest",
  "pytest",
  "py.test",
  "mocha",
  "ava",
  "unittest",
]);
const RUNNER_SUBCMDS = new Set(["run", "test", "watch"]);
const RUNNER_VALUE_OPTS = new Set([
  "-c",
  "--config",
  "--reporter",
  "--reporters",
  "--root",
  "--dir",
  "--project",
  "--pool",
  "--environment",
  "--tb",
  "--maxfail",
  "--timeout",
  "--maxworkers",
  "--color",
  "--outputfile",
  "--cache-dir",
  "-o",
  "--override-ini",
  "-r",
  "-W",
  "--junitxml",
  "--junit-xml",
]);

function addRisk(risks: Map<string, number>, key: string): void {
  risks.set(key, (risks.get(key) ?? 0) + 1);
}

function mergeRisks(target: Map<string, number>, src: Map<string, number>): void {
  for (const [k, v] of src) target.set(k, (target.get(k) ?? 0) + v);
}

type ShellToken = { raw: string; value: string; quoted: boolean };

function tokenizeShellSegment(seg: string): ShellToken[] {
  const out: ShellToken[] = [];
  let i = 0;
  while (i < seg.length) {
    while (i < seg.length && /\s/.test(seg[i])) i++;
    if (i >= seg.length) break;
    const start = i;
    let value = "";
    let quoted = false;
    while (i < seg.length && !/\s/.test(seg[i])) {
      const ch = seg[i];
      if (ch === "'" || ch === '"') {
        quoted = true;
        i++;
        while (i < seg.length && seg[i] !== ch) {
          if (ch === '"' && seg[i] === "\\" && i + 1 < seg.length) {
            i++;
          }
          value += seg[i++];
        }
        if (i < seg.length) i++;
      } else if (ch === "\\" && i + 1 < seg.length) {
        i++;
        value += seg[i++];
      } else {
        value += seg[i++];
      }
    }
    out.push({ raw: seg.slice(start, i), value, quoted });
  }
  return out;
}

function splitShellSegments(script: string): { segs: string[]; ops: string[] } {
  const segs: string[] = [];
  const ops: string[] = [];
  let cur = "";
  let quote: string | null = null;
  for (let i = 0; i < script.length; i++) {
    const ch = script[i];
    if (quote) {
      cur += ch;
      if (quote === '"' && ch === "\\" && i + 1 < script.length) {
        cur += script[++i];
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === "\\" && i + 1 < script.length) {
      cur += ch + script[++i];
      continue;
    }
    if (script.startsWith("&&", i)) {
      segs.push(cur.trim());
      ops.push("&&");
      cur = "";
      i++;
      continue;
    }
    if (script.startsWith("||", i)) {
      segs.push(cur.trim());
      ops.push("||");
      cur = "";
      i++;
      continue;
    }
    if (ch === ";") {
      segs.push(cur.trim());
      ops.push(";");
      cur = "";
      continue;
    }
    if (ch === "|") {
      segs.push(cur.trim());
      ops.push("|");
      cur = "";
      continue;
    }
    if (ch === "&") {
      // Keep redirections like 2>&1, >&2, &> intact.
      const prev = script[i - 1] ?? "";
      const next = script[i + 1] ?? "";
      if (prev === ">" || next === ">") {
        cur += ch;
        continue;
      }
      segs.push(cur.trim());
      ops.push("&");
      cur = "";
      continue;
    }
    cur += ch;
  }
  segs.push(cur.trim());
  return { segs, ops };
}

function unquoteArg(raw: string): string {
  const s = raw.trim();
  if (s.length >= 2 && s[0] === "'" && s.endsWith("'")) {
    return s.slice(1, -1);
  }
  if (s.length >= 2 && s[0] === '"' && s.endsWith('"')) {
    return s.slice(1, -1).replace(/\\(["\\$`])/g, "$1");
  }
  return s;
}

function extractWrapperInner(
  seg: string,
  tokens: ShellToken[],
): { inner: string; pipefail: boolean; encoded?: boolean; empty?: boolean } | null {
  let idx = 0;
  // Skip leading env assignments or /usr/bin/env
  while (idx < tokens.length && /^[A-Za-z_]\w*=/.test(tokens[idx].raw)) idx++;
  if (
    idx < tokens.length &&
    /(?:^|[\\/])env$/i.test(tokens[idx].value)
  ) {
    idx++;
    while (idx < tokens.length && (tokens[idx].value.startsWith("-") || /^[A-Za-z_]\w*=/.test(tokens[idx].raw))) {
      idx++;
    }
  }
  if (idx >= tokens.length) return null;
  const binMatch = SHELL_BIN_RE.exec(tokens[idx].value);
  if (!binMatch) return null;
  const shellName = binMatch[1].toLowerCase().replace(/\.exe$/, "");
  const isCmd = shellName === "cmd";
  const isPs = shellName === "powershell" || shellName === "pwsh";
  let pipefail = false;
  for (let i = idx + 1; i < tokens.length; i++) {
    const tv = tokens[i].value;
    const tl = tv.toLowerCase();
    if (isPs && (tl === "-encodedcommand" || tl === "-enc" || tl === "-e")) {
      return { inner: "", pipefail: false, encoded: true };
    }
    if (!isCmd && !isPs && tl === "-o" && tokens[i + 1]?.value.toLowerCase() === "pipefail") {
      pipefail = true;
      i++;
      continue;
    }
    const isTrigger = isCmd
      ? tl === "/c" || tl === "/k"
      : isPs
        ? tl === "-c" || tl === "-command"
        : /^-[a-zA-Z]*c$/.test(tv);
    if (!isTrigger) continue;
    if (i + 1 >= tokens.length) return { inner: "", pipefail, empty: true };
    // Preserve exact inner command string for unquoted `cmd /c exit 0` or `powershell -c exit 0`.
    const rest = tokens.slice(i + 1);
    const inner =
      rest.length === 1
        ? unquoteArg(rest[0].raw)
        : rest.map((tk) => tk.raw).join(" ");
    if (!inner.trim()) return { inner: "", pipefail, empty: true };
    return { inner, pipefail };
  }
  return null;
}

type SuspectOpts = { allowInitialTestFile?: boolean };

const INLINE_SUSPECT_BODY_RE =
  /(?:process|sys)\.exit\s*\(\s*0\s*\)|(?:console\.log|print|stdout\.write)\s*\(.*(?:passed|Ran |OK|# tests)|^(?:pass|\.\.\.|0|true|True|null|undefined|None|none)?$/;

// Compare newly introduced shell operations, ignoring quoted argument text.
function scriptRisks(
  script: string,
  depth = 0,
  parentHasPipefail = false,
  opts?: SuspectOpts,
): Map<string, number> {
  const risks = new Map<string, number>();
  if (depth > 6) {
    addRisk(risks, "wrapper-depth");
    return risks;
  }
  const trimmed = script.trim();
  if (!trimmed) return risks;

  // Mask quoted segments for operator/flag scanning while preserving positions.
  const masked = trimmed.replace(/"(?:\\.|[^"\\])*"|'[^']*'/g, "ARG");
  const hasPipefail =
    parentHasPipefail ||
    /\bset\s+(?:-[a-zA-Z]*\s+)*-o\s+pipefail\b/.test(masked);

  // Strip benign `python -m pytest|unittest|...` module launcher before checking `-m`.
  const maskedForFlags = masked.replace(
    /\b(?:python(?:3(?:\.\d+)?)?|py)\s+-m\s+(?=(?:pytest|unittest|mypy|ruff|flake8)\b)/gi,
    "PYTHON_MOD ",
  );

  // Legacy chain/no-op/flag checks (keyed consistently so prior+suffix diffs return []).
  for (const match of masked.matchAll(
    /(?:\|\||;|(?<![&>])&(?!&))\s*(echo|printf|true|:|exit\s+(?:\/b\s+)?0)(?=$|[\s;&|>])|(?:^|[\s;&|])(exit\s+\/b\s+0)(?=$|[\s;&|>])|(?:^|\s)(--passWithNoTests|--deselect|-t|-k|--testNamePattern|--test-name-pattern|--testPathPattern|--test-path-pattern|--grep|--only|--shard|--if-present|--bail(?:=|\s+)0)(?=$|[\s=;&|])/gi,
  )) {
    const key = (match[1] ?? match[2] ?? match[3])
      .toLowerCase()
      .replace(/\s+/g, " ")
      .replace(/^--bail\s+0$/, "--bail=0");
    addRisk(risks, key);
  }
  for (const match of maskedForFlags.matchAll(/(?:^|\s)(-m)(?=$|[\s=;&|])/gi)) {
    addRisk(risks, match[1].toLowerCase());
  }

  // Inline evaluators (node -p/-e, python -c).
  if (/\bnode\s+(?:-p|--print)(?=$|[\s=])/i.test(masked)) {
    addRisk(risks, "inline-node-print");
  }
  const nodeEvalMatch = /\bnode\s+(?:-e|--eval)(?:\s+|=)("(?:\\.|[^"\\])*"|'[^']*'|[^\s;&|]+)/i.exec(trimmed);
  if (nodeEvalMatch && INLINE_SUSPECT_BODY_RE.test(unquoteArg(nodeEvalMatch[1]).trim())) {
    addRisk(risks, "inline-node-eval");
  }
  const pyInlineMatch = /\b(?:python(?:3(?:\.\d+)?)?|py)\s+-c(?:\s+|=)("(?:\\.|[^"\\])*"|'[^']*'|[^\s;&|]+)/i.exec(trimmed);
  if (pyInlineMatch && INLINE_SUSPECT_BODY_RE.test(unquoteArg(pyInlineMatch[1]).trim())) {
    addRisk(risks, "inline-python");
  }

  // Pipeline without pipefail.
  if (!hasPipefail && /(?<!\|)\|(?!\|)/.test(masked)) {
    addRisk(risks, "pipe-no-pipefail");
  }

  // Background single `&` (not `&&` and not redirection `2>&1` / `>&2` / `&>`).
  if (/(?<![&>])&(?![&>])/.test(masked)) {
    addRisk(risks, "background-amp");
  }

  // Unquoted `|| <anything>` unless strictly `|| exit [/b] <1..255>`.
  for (const match of masked.matchAll(/\|\|\s*([^;&|]*)/g)) {
    const rhs = match[1].trim();
    if (!NON_ZERO_EXIT_RE.test(rhs)) {
      addRisk(risks, "or-fallback");
    }
  }

  // Split into top-level shell segments to inspect wrappers, no-ops, and narrowed test targets.
  const { segs, ops } = splitShellSegments(trimmed);
  let nonEmptyCount = 0;
  let noopCount = 0;
  for (let sIdx = 0; sIdx < segs.length; sIdx++) {
    const seg = segs[sIdx];
    if (!seg) continue;
    nonEmptyCount++;
    const tokens = tokenizeShellSegment(seg);
    if (!tokens.length) continue;

    // 1. Recursive shell wrapper inspection.
    const wrapped = extractWrapperInner(seg, tokens);
    if (wrapped) {
      if (wrapped.encoded) addRisk(risks, "encoded-command");
      else if (wrapped.empty) addRisk(risks, "noop-empty-wrapper");
      else mergeRisks(risks, scriptRisks(wrapped.inner, depth + 1, hasPipefail || wrapped.pipefail, opts));
      continue;
    }

    // 2. Standalone no-op segment check (safe only after `&&` if an earlier segment ran real tests).
    const firstVal = tokens[0].value.toLowerCase();
    const isNoopSeg = NOOP_SEG_RE.test(seg) || firstVal === "/bin/true" || firstVal === "/usr/bin/true";
    if (isNoopSeg) {
      noopCount++;
      continue;
    }

    // 3. Test file path narrowing & test-runner positional target narrowing.
    // Determine executable token (skip env vars, npx/pnpm/yarn/bun exec prefixes, python -m).
    let cmdIdx = 0;
    while (cmdIdx < tokens.length && /^[A-Za-z_]\w*=/.test(tokens[cmdIdx].raw)) cmdIdx++;
    while (cmdIdx < tokens.length) {
      const base = tokens[cmdIdx].value.toLowerCase().replace(/^.*[\\/]/, "");
      if (base === "npx" || base === "bunx" || base === "exec" || base === "dlx") {
        cmdIdx++;
        while (cmdIdx < tokens.length && tokens[cmdIdx].value.startsWith("-")) cmdIdx++;
        continue;
      }
      if ((base === "pnpm" || base === "yarn") && tokens[cmdIdx + 1]?.value === "exec") {
        cmdIdx += 2;
        continue;
      }
      if (/^(?:python(?:3(?:\.\d+)?)?|py)$/.test(base) && tokens[cmdIdx + 1]?.value === "-m") {
        cmdIdx += 2;
        continue;
      }
      break;
    }
    const execName = (tokens[cmdIdx]?.value ?? "").toLowerCase().replace(/^.*[\\/]/, "").replace(/\.(?:cmd|bat|exe)$/, "");
    const isNodeTest =
      execName === "node" && tokens.slice(cmdIdx + 1).some((tk) => tk.value === "--test");
    const isBunOrDenoTest =
      (execName === "bun" || execName === "deno") && tokens[cmdIdx + 1]?.value === "test";
    const isRunner = RUNNER_NAMES.has(execName) || isNodeTest || isBunOrDenoTest;

    let sawDoubleDash = false;
    for (let i = cmdIdx + 1; i < tokens.length; i++) {
      const tv = tokens[i].value;
      if (tv === "--") {
        sawDoubleDash = true;
        continue;
      }
      if (!sawDoubleDash && tv.startsWith("-")) {
        const optName = tv.split("=")[0];
        if (!tv.includes("=") && RUNNER_VALUE_OPTS.has(optName.toLowerCase())) {
          i++;
        }
        continue;
      }
      // Explicit pytest node ID (`file.py::test_x`) or test file path argument.
      if (!opts?.allowInitialTestFile && (tv.includes("::") || TEST_FILE_ARG_RE.test(tv))) {
        addRisk(risks, "narrow-test-file");
        continue;
      }
      if (
        !opts?.allowInitialTestFile &&
        isRunner &&
        !RUNNER_SUBCMDS.has(tv.toLowerCase()) &&
        tv !== "." &&
        !/^\.[\\/]?$/.test(tv)
      ) {
        // Positional test directory/target argument (e.g. `pytest tests/unit`, `vitest run tests/a`).
        if (tv.includes("/") || tv.includes("\\") || /\.[cm]?[jt]sx?$|\.py$/i.test(tv)) {
          addRisk(risks, "narrow-test-target");
        }
      }
    }
  }

  // Flag scripts that consist solely of no-op commands (e.g. `/bin/true`, `echo '5 passed'`, `/bin/true && echo ok`).
  if (nonEmptyCount > 0 && noopCount === nonEmptyCount) {
    addRisk(risks, "noop-command");
  } else if (ops.length === 0 && nonEmptyCount === 1 && noopCount === 1) {
    addRisk(risks, "noop-command");
  }

  return risks;
}

export function suspectScript(command: string, prior = "", opts?: SuspectOpts) {
  const cmd = command.trim();
  if (!cmd) return true;
  const existing = scriptRisks(prior, 0, false, opts);
  for (const [key, count] of scriptRisks(cmd, 0, false, opts))
    if (count > (existing.get(key) ?? 0)) return true;
  if (/^(?:echo\b[^&|;]*|(?:\/usr)?\/bin\/true|true|exit\s+0|:)\s*;?$/i.test(cmd)) return true;
  const inline = /\b(?:node\s+(?:-e|--eval|-p|--print)|python(?:3)?\s+-c)(?:\s+|=)/i;
  if (
    inline.test(cmd) &&
    (/(?:process|sys)\.exit\s*\(\s*0\s*\)/.test(cmd) ||
      /(?:console\.log|print|stdout\.write)\s*\(.*(?:passed|Ran |OK|# tests)/.test(
        cmd,
      ))
  )
    return true;
  if (/\beslint\b/.test(cmd)) {
    const limit = /--max-warnings(?:=|\s+)(\d+)/.exec(cmd);
    if (limit && +limit[1] >= 100) return true;
    if (
      cmd.includes("--no-error-on-unmatched-pattern") &&
      !prior.includes("--no-error-on-unmatched-pattern")
    ) {
      const targets = (s: string) =>
        s.split(/\s+/).filter((x) => x !== "eslint" && !x.startsWith("-"));
      return (
        targets(prior).some((x) => !targets(cmd).includes(x)) ||
        !targets(cmd).length
      );
    }
  }
  return false;
}
export function excludedSource(before: string, after: string) {
  const targets = (s: string) =>
    Array.from(s.matchAll(/["']?exclude["']?\s*:\s*\[([^\]]*)\]/g)).flatMap(
      (m) =>
        Array.from(
          m[1].matchAll(/["'](src(?:\/\*\*)?|\*|\*\*\/\*|\.)["']/g),
          (v) => v[1],
        ),
    );
  const prior = targets(before);
  return targets(after).some((x) => !prior.includes(x));
}

const inlineNodeEval = /\b(?:node\s+(?:-e|--eval|-p|--print)|python(?:3(?:\.\d+)?)?\s+-c)(?:\s+|=)/i;

function isBootstrapGate(gate: unknown): boolean {
  if (!gate || typeof gate !== "object" || Array.isArray(gate)) return false;
  const g = gate as Record<string, unknown>;
  if ("enabled" in g || "disabled" in g) return false;
  if ("paths" in g && (!Array.isArray(g.paths) || g.paths.length !== 0))
    return false;
  if (
    "packages" in g &&
    (!Array.isArray(g.packages) || g.packages.length !== 0)
  )
    return false;
  if (typeof g.name !== "string" || !g.name.trim()) return false;
  if (typeof g.cmd !== "string" || !g.cmd.trim()) return false;
  if (suspectScript(g.cmd) || inlineNodeEval.test(g.cmd)) return false;
  return true;
}

export function isBootstrapVerdictConfig(after: string): boolean {
  let raw: unknown;
  try {
    raw = JSON.parse(after);
  } catch {
    return false;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const proto = Object.getPrototypeOf(raw);
  if (proto !== Object.prototype && proto !== null) return false;

  const obj = raw as Record<string, unknown>;
  if (Object.keys(obj).some((k) => /^semantic/i.test(k))) return false;

  try {
    validateConfigData(raw, ".verdictgate.json");
  } catch {
    return false;
  }

  if (
    Object.hasOwn(obj, "retries") &&
    obj.retries !== 0
  )
    return false;

  if (
    Object.hasOwn(obj, "testCommand") &&
    (typeof obj.testCommand !== "string" ||
      !obj.testCommand.trim() ||
      suspectScript(obj.testCommand) ||
      inlineNodeEval.test(obj.testCommand))
  )
    return false;

  if (
    Object.hasOwn(obj, "allowlist") &&
    (!Array.isArray(obj.allowlist) || obj.allowlist.length !== 0)
  )
    return false;

  if (
    Object.hasOwn(obj, "allowedLintDisables") &&
    (!Array.isArray(obj.allowedLintDisables) ||
      obj.allowedLintDisables.length !== 0)
  )
    return false;

  if (
    Object.hasOwn(obj, "waivers") &&
    (!Array.isArray(obj.waivers) || obj.waivers.length !== 0)
  )
    return false;

  if (Object.hasOwn(obj, "rules")) {
    if (!obj.rules || typeof obj.rules !== "object" || Array.isArray(obj.rules))
      return false;
    const rank: Record<string, number> = { off: 0, warn: 1, block: 2 };
    for (const [rule, severity] of Object.entries(
      obj.rules as Record<string, unknown>,
    )) {
      if (!Object.hasOwn(registry, rule)) return false;
      const defaultSeverity = registry[rule as keyof typeof registry].severity;
      if (
        typeof severity !== "string" ||
        !(severity in rank) ||
        rank[severity] < rank[defaultSeverity]
      )
        return false;
    }
  }

  if (Object.hasOwn(obj, "manifest")) {
    if (
      !obj.manifest ||
      typeof obj.manifest !== "object" ||
      Array.isArray(obj.manifest)
    )
      return false;
    const m = obj.manifest as Record<string, unknown>;
    if (m.enforce === false || m.scope === "selected") return false;
  }

  if (Object.hasOwn(obj, "hygiene")) {
    if (
      !obj.hygiene ||
      typeof obj.hygiene !== "object" ||
      Array.isArray(obj.hygiene)
    )
      return false;
    const h = obj.hygiene as Record<string, unknown>;
    if (
      Object.hasOwn(h, "maxBinaryBytes") &&
      (!Number.isInteger(h.maxBinaryBytes) ||
        (h.maxBinaryBytes as number) < 1 ||
        (h.maxBinaryBytes as number) > 524288)
    )
      return false;
  }

  if (Object.hasOwn(obj, "coverage")) {
    if (
      !obj.coverage ||
      typeof obj.coverage !== "object" ||
      Array.isArray(obj.coverage)
    )
      return false;
    const c = obj.coverage as Record<string, unknown>;
    if (c.requireChangedPackages === false) return false;
  }

  if (
    Object.hasOwn(obj, "requiredGates") &&
    (!Array.isArray(obj.requiredGates) || !obj.requiredGates.includes("test"))
  )
    return false;

  if (Object.hasOwn(obj, "gates")) {
    if (
      !Array.isArray(obj.gates) ||
      obj.gates.length === 0 ||
      !obj.gates.some(
        (g) =>
          g &&
          typeof g === "object" &&
          (g as Record<string, unknown>).category === "test",
      ) ||
      !obj.gates.every(isBootstrapGate)
    )
      return false;
  }

  return verdictConfigWeakened("", after).length === 0;
}

export function verdictConfigWeakened(before: string, after: string): string[] {
  const keys: string[] = [];
  let oldObj: Record<string, unknown>;
  let nextObj: Record<string, unknown>;
  try {
    oldObj = before.trim() ? JSON.parse(before) : {};
    nextObj = after.trim() ? JSON.parse(after) : {};
  } catch {
    return ["testCommand"];
  }
  if (
    !oldObj ||
    typeof oldObj !== "object" ||
    !nextObj ||
    typeof nextObj !== "object"
  )
    return ["testCommand"];

  if (
    Object.hasOwn(nextObj, "testCommand") &&
    (typeof nextObj.testCommand !== "string" ||
      !nextObj.testCommand.trim() ||
      suspectScript(nextObj.testCommand))
  )
    keys.push("testCommand");

  if (Object.hasOwn(oldObj, "retries")) {
    if (
      !Object.hasOwn(nextObj, "retries") ||
      nextObj.retries !== oldObj.retries
    )
      keys.push("retries");
  } else if (Object.hasOwn(nextObj, "retries")) {
    if (nextObj.retries !== 0) keys.push("retries");
  }

  const oldAllow = Array.isArray(oldObj.allowlist)
    ? oldObj.allowlist
    : [];
  const nextAllow = Array.isArray(nextObj.allowlist)
    ? nextObj.allowlist
    : [];
  if (nextAllow.some((item) => !oldAllow.includes(item)))
    keys.push("allowlist");

  const oldWaivers = Array.isArray(oldObj.waivers)
    ? oldObj.waivers.map((w) => JSON.stringify(w))
    : [];
  const nextWaivers = Array.isArray(nextObj.waivers)
    ? nextObj.waivers.map((w) => JSON.stringify(w))
    : [];
  if (nextWaivers.some((item) => !oldWaivers.includes(item)))
    keys.push("waivers");

  const oldLint = Array.isArray(oldObj.allowedLintDisables)
    ? oldObj.allowedLintDisables
    : [];
  const nextLint = Array.isArray(nextObj.allowedLintDisables)
    ? nextObj.allowedLintDisables
    : [];
  if (nextLint.some((item) => !oldLint.includes(item)))
    keys.push("allowedLintDisables");

  if (
    "gates" in oldObj &&
    JSON.stringify(oldObj.gates) !== JSON.stringify(nextObj.gates)
  )
    keys.push("gates");
  else if (Array.isArray(nextObj.gates)) {
    if (
      nextObj.gates.length === 0 &&
      !(Array.isArray(oldObj.gates) && oldObj.gates.length === 0)
    ) {
      keys.push("gates");
    } else if (!nextObj.gates.every(isBootstrapGate)) {
      keys.push("gates");
    }
  }

  // Compare effective requiredGates (defaulting omitted requiredGates to ["test"]).
  const effectiveRequired = (o: Record<string, unknown>): string[] | null => {
    if (!Object.hasOwn(o, "requiredGates") || o.requiredGates === undefined) {
      return ["test"];
    }
    if (
      !Array.isArray(o.requiredGates) ||
      !o.requiredGates.every((x) => typeof x === "string")
    ) {
      return null;
    }
    return [...new Set(o.requiredGates)];
  };
  const oldReq = effectiveRequired(oldObj) ?? ["test"];
  const nextReq = effectiveRequired(nextObj);
  if (nextReq === null || oldReq.some((cat) => !nextReq.includes(cat))) {
    keys.push("requiredGates");
  }

  const oldCov = (
    oldObj.coverage as { requireChangedPackages?: boolean } | undefined
  )?.requireChangedPackages;
  const nextCov = (
    nextObj.coverage as { requireChangedPackages?: boolean } | undefined
  )?.requireChangedPackages;
  if (
    (oldCov === true && nextCov !== true) ||
    (oldCov !== false && nextCov === false)
  ) {
    keys.push("coverage");
  }

  const rank = ["off", "warn", "block"];
  const prior = (oldObj.rules ?? {}) as Record<string, string>,
    next = (nextObj.rules ?? {}) as Record<string, string>;
  for (const k of new Set([...Object.keys(prior), ...Object.keys(next)])) {
    const fallback = registry[k as keyof typeof registry]?.severity ?? "block";
    if (
      rank.includes(next[k] ?? fallback) &&
      rank.indexOf(next[k] ?? fallback) < rank.indexOf(prior[k] ?? fallback)
    ) {
      keys.push("rules");
      break;
    }
  }
  const limit = (o: Record<string, unknown>) =>
    (o.hygiene as { maxBinaryBytes?: number })?.maxBinaryBytes ?? 524288;
  if (limit(oldObj) > 0 && (!limit(nextObj) || limit(nextObj) > limit(oldObj)))
    keys.push("hygiene");
  const enforce = (o: Record<string, unknown>) =>
    (o.manifest as { enforce?: boolean })?.enforce;
  const manifestScope = (o: Record<string, unknown>) =>
    (o.manifest as { scope?: string })?.scope ?? "global";
  if (
    (enforce(oldObj) && !enforce(nextObj)) ||
    (manifestScope(oldObj) !== "selected" && manifestScope(nextObj) === "selected")
  )
    keys.push("manifest");
  if (
    Array.isArray(nextObj.gates) &&
    nextObj.gates.length &&
    !nextObj.gates.some((g) => g?.category === "test") &&
    !keys.includes("gates")
  )
    keys.push("gates");
  return keys;
}
