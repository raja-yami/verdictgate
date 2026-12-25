import type { Rule } from "../../types";

export const suppression =
  /@ts-(?:ignore|nocheck|expect-error)|(?:type|pyright):\s*ignore|\bnoqa\b|biome-ignore|eslint-disable/;
export const cast = /\bas\s+(?:any\b|unknown\s+as\s+\w)/;

const hardSuppression =
  /@ts-(?:ignore|nocheck|expect-error)|(?:type|pyright):\s*ignore|\bnoqa\b/;
const typeSafetyLintRule =
  /^@typescript-eslint\/(?:no-explicit-any|ban-ts-comment|no-unsafe-.*|prefer-ts-expect-error)$/;

export function classifySuppression(
  comment: string,
  allowedLintDisables: string[] = [],
): Rule | null {
  if (!comment) return null;
  if (hardSuppression.test(comment)) return "TYPE_SUPPRESSION";
  let result: Rule | null = null;
  for (const m of comment.matchAll(/\bbiome-ignore\b(?:[ \t]+([^\s:]+))?/g)) {
    const id = m[1];
    if (!id || id === "lint" || /\/noExplicitAny$/.test(id))
      return "TYPE_SUPPRESSION";
    if (id.startsWith("lint/") && !allowedLintDisables.includes(id))
      result = "LINT_SUPPRESSION_SCOPED";
  }
  for (const match of comment
    .replaceAll("*/", " ")
    .matchAll(
      /\beslint-disable(?:-(?:next-line|line))?\b([\s\S]*?)(?=\beslint-disable\b|$)/gi,
    )) {
    const tail = match[1].split("--")[0].trim();
    if (!tail) return "TYPE_SUPPRESSION";
    const ruleIds = tail
      .split(/[\s,]+/)
      .map((r) => r.trim())
      .filter((r) => /^[a-zA-Z@][\w/-]*$/.test(r));
    if (!ruleIds.length) return "TYPE_SUPPRESSION";
    if (ruleIds.some((r) => typeSafetyLintRule.test(r)))
      return "TYPE_SUPPRESSION";
    const allowed = new Set(allowedLintDisables);
    if (!ruleIds.every((r) => allowed.has(r)))
      result = "LINT_SUPPRESSION_SCOPED";
  }
  return result;
}
