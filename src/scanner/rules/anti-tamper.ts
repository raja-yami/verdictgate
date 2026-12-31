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
          suspectScript(next[k], old[k])),
    );
  } catch (error) {
    throw Error("Cannot compare package.json scripts: " + String(error));
  }
}

// Compare newly introduced shell operations, ignoring quoted argument text.
function scriptRisks(script: string) {
  const text = script.replace(/"(?:\\.|[^"\\])*"|'[^']*'/g, "ARG");
  const risks = new Map<string, number>();
  for (const match of text.matchAll(
    /(?:\|\||;|(?<![&>])&(?!&))\s*(echo|printf|true|:|exit\s+(?:\/b\s+)?0)(?=$|[\s;&|>])|(?:^|[\s;&|])(exit\s+\/b\s+0)(?=$|[\s;&|>])|(?:^|\s)(--passWithNoTests|--deselect|-t|--test-name-pattern|--grep)(?=$|[\s=;&|])/gi,
  )) {
    const key = (match[1] ?? match[2] ?? match[3])
      .toLowerCase()
      .replace(/\s+/g, " ");
    risks.set(key, (risks.get(key) ?? 0) + 1);
  }
  return risks;
}
export function suspectScript(command: string, prior = "") {
  const cmd = command.trim();
  const existing = scriptRisks(prior);
  for (const [key, count] of scriptRisks(cmd))
    if (count > (existing.get(key) ?? 0)) return true;
  if (/^(?:echo\b[^&|;]*|true|exit\s+0|:)\s*;?$/i.test(cmd)) return true;
  const inline = /\b(?:node\s+(?:-e|--eval)|python(?:3)?\s+-c)(?:\s+|=)/i;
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

const inlineNodeEval = /\bnode\s+(?:-e|--eval)(?:\s+|=)/i;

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
    typeof nextObj.testCommand === "string" &&
    suspectScript(nextObj.testCommand)
  )
    keys.push("testCommand");

  if (Object.hasOwn(oldObj, "retries")) {
    if (
      !Object.hasOwn(nextObj, "retries") ||
      nextObj.retries !== oldObj.retries
    )
      keys.push("retries");
  } else if (Object.hasOwn(nextObj, "retries")) {
    if (
      typeof nextObj.retries !== "number" ||
      !Number.isInteger(nextObj.retries) ||
      nextObj.retries < 0 ||
      nextObj.retries > 2 ||
      nextObj.retries > 0
    )
      keys.push("retries");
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
    for (const g of nextObj.gates) {
      if (
        g &&
        typeof g === "object" &&
        typeof (g as Record<string, unknown>).cmd === "string" &&
        suspectScript(String((g as Record<string, unknown>).cmd))
      ) {
        keys.push("gates");
        break;
      }
    }
  }

  if (
    "requiredGates" in oldObj &&
    JSON.stringify(oldObj.requiredGates) !==
      JSON.stringify(nextObj.requiredGates)
  )
    keys.push("requiredGates");

  if (
    "coverage" in oldObj &&
    JSON.stringify(oldObj.coverage) !== JSON.stringify(nextObj.coverage)
  )
    keys.push("coverage");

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
