import { configuration } from "../registry";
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
    return ["test", "typecheck", "lint"].filter(
      (k) =>
        typeof next[k] === "string" &&
        old[k] !== next[k] &&
        /^\s*(?:echo\b[^&|;]*|true|exit\s+0)\s*;?\s*$/i.test(next[k]),
    );
  } catch (error) {
    throw Error("Cannot compare package.json scripts: " + String(error));
  }
}
