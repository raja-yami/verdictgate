// One-way ratchet: semantic evidence may only raise the verdict floor.
// Deterministic findings, waivers and exit codes are never lowered.
// This module must never import `receipt()`; it only reuses `exitCodeOf`.
import { exitCodeOf } from "../reporter/receipt";
import type { Receipt, Verdict } from "../types";
import type { SemanticBlock, SemanticFinding } from "./types";

export const RANK: Readonly<Record<Verdict, number>> = Object.freeze({
  PASS: 0,
  WARN: 1,
  BLOCKED: 2,
  ERROR: 3,
});

export type RatchetOptions = {
  /** Reserved for a future `--semantic=enforce`; default false. */
  readonly enforce?: boolean;
};

export function applySemantic(
  base: Receipt,
  accepted: readonly SemanticFinding[],
  opts: RatchetOptions = {},
): Receipt {
  const next: Receipt = structuredClone(base);
  if (!accepted.length) return next;
  const floor: Verdict = opts.enforce ? "BLOCKED" : "WARN";
  next.status = RANK[floor] > RANK[base.status] ? floor : base.status;
  if (opts.enforce) next.summary.blockers += accepted.length;
  return next;
}

const findingKey = (f: unknown) => JSON.stringify(f);

export function assertRatchet(base: Receipt, next: Receipt): void {
  if (!(next.status in RANK) || RANK[next.status] < RANK[base.status])
    throw Error(`Ratchet violation: status ${base.status} -> ${next.status}`);
  if (exitCodeOf(next.status) < exitCodeOf(base.status))
    throw Error("Ratchet violation: exit code lowered");
  if (next.summary.blockers < base.summary.blockers)
    throw Error("Ratchet violation: blockers lowered");
  const remaining = new Map<string, number>();
  for (const f of next.findings) {
    const k = findingKey(f);
    remaining.set(k, (remaining.get(k) ?? 0) + 1);
  }
  for (const f of base.findings) {
    const k = findingKey(f);
    const n = remaining.get(k) ?? 0;
    if (n < 1)
      throw Error(
        `Ratchet violation: deterministic finding ${f.rule} at ${f.file}:${f.line} changed or removed`,
      );
    remaining.set(k, n - 1);
  }
}

export type RatchetOutcome = { receipt: Receipt; semantic: SemanticBlock };

/**
 * Apply accepted findings under the ratchet. Any violation (including a bug
 * in `apply`) reverts to the untouched base with status `internal_error`.
 */
export function runRatchet(
  base: Receipt,
  semantic: SemanticBlock,
  accepted: readonly SemanticFinding[],
  opts: RatchetOptions = {},
  apply: typeof applySemantic = applySemantic,
): RatchetOutcome {
  const snapshot = structuredClone(base);
  try {
    const next = apply(base, accepted, opts);
    assertRatchet(snapshot, next);
    return { receipt: next, semantic: { ...semantic, findings: [...accepted] } };
  } catch (e) {
    return {
      receipt: snapshot,
      semantic: {
        ...semantic,
        status: "internal_error",
        findings: [],
        reason: e instanceof Error ? e.message : String(e),
      },
    };
  }
}
