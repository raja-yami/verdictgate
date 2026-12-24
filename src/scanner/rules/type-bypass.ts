import type { Rule } from "../../types";

export const suppression =
  /@ts-(?:ignore|nocheck|expect-error)|(?:type|pyright):\s*ignore|\bnoqa\b|eslint-disable/;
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
  const match =
    /\beslint-disable(?:-(?:next-line|line))?\b([^\r\n*]*)/i.exec(comment);
  if (!match) return null;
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
  if (ruleIds.every((r) => allowed.has(r))) return null;
  return "LINT_SUPPRESSION_SCOPED";
}
