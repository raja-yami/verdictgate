// Orchestrator for the optional semantic audit layer.
// Loaded dynamically by `src/cli.ts` only when `--semantic` or
// `--semantic-dry-run` is explicitly passed on the CLI.
import type { Line, Receipt } from "../types";
import { runRatchet } from "./ratchet";
import {
  buildEgressPayload,
  isSensitivePath,
  normalizeEgressPath,
} from "./redact-egress";
import type {
  EgressPayload,
  SemanticBlock,
  SemanticPayloadSummary,
  SemanticProvider,
} from "./types";
import { validateProposals } from "./validate";

export const PROMPT_VERSION = "sem-v1";

export { buildEgressPayload, EGRESS_FORMAT } from "./redact-egress";
export { validateProposals } from "./validate";
export { applySemantic, assertRatchet, runRatchet } from "./ratchet";
export { SEMANTIC_RULES } from "./types";

export type SemanticRunInput = {
  readonly base: Receipt;
  readonly sets: readonly (readonly Line[])[];
  readonly changedFiles: readonly string[];
  readonly fileContexts?: ReadonlyMap<string, { readonly after: string }>;
  readonly dryRun: boolean;
  readonly provider?: SemanticProvider | null;
  readonly enforce?: boolean;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
  readonly maxFiles?: number;
};

export type SemanticRunOutput = {
  readonly receipt: Receipt;
  readonly semantic: SemanticBlock;
  readonly payload: EgressPayload;
};

/** Render a redacted-only dry-run summary for stderr inspection. */
export function formatDryRunSummary(
  payload: EgressPayload,
  block: SemanticBlock,
): string {
  const lines: string[] = [
    `[semantic dry-run] status=${block.status} files=${payload.fileCount} hunks=${payload.hunkCount} bytes=${payload.bytes} truncated=${payload.truncated} redactions=${payload.redactions} droppedHunks=${payload.droppedHunks} sha256=${payload.sha256}`,
  ];
  if (payload.droppedFiles.length > 0) {
    lines.push(`droppedFiles: ${payload.droppedFiles.join(", ")}`);
  }
  for (const file of payload.files) {
    for (const hunk of file.hunks) {
      lines.push(`--- ${file.path} (L${hunk.startLine}) ---`);
      for (const line of hunk.lines) {
        lines.push(`${line.added ? "+" : " "} ${line.line}: ${line.text}`);
      }
    }
  }
  return lines.join("\n");
}

function summarizePayload(payload: EgressPayload): SemanticPayloadSummary {
  return {
    bytes: payload.bytes,
    sha256: payload.sha256,
    files: payload.fileCount,
    hunks: payload.hunkCount,
    truncated: payload.truncated,
    redactions: payload.redactions,
    droppedHunks: payload.droppedHunks,
  };
}

export async function runSemantic(
  input: SemanticRunInput,
): Promise<SemanticRunOutput> {
  const priorityFiles = [...new Set(input.base.findings.map((f) => f.file))];
  const rawPayload = buildEgressPayload({
    sets: input.sets,
    contexts: input.fileContexts,
    priorityFiles,
    maxBytes: input.maxBytes,
    maxFiles: input.maxFiles,
  });
  const extraDropped = input.changedFiles
    .filter((f) => isSensitivePath(f))
    .map((f) => normalizeEgressPath(f));
  const droppedFiles = [
    ...new Set([...rawPayload.droppedFiles, ...extraDropped]),
  ].sort();
  const payload =
    droppedFiles.length === rawPayload.droppedFiles.length
      ? rawPayload
      : { ...rawPayload, droppedFiles };
  const payloadSummary = summarizePayload(payload);
  const untouched = structuredClone(input.base);

  if (input.dryRun) {
    return {
      receipt: untouched,
      payload,
      semantic: {
        status: "dry_run",
        provider: input.provider?.name ?? null,
        model: input.provider?.defaultModel ?? null,
        promptVersion: PROMPT_VERSION,
        payload: payloadSummary,
        latencyMs: 0,
        usage: null,
        findings: [],
        rejectedClaims: 0,
      },
    };
  }

  if (!input.provider) {
    return {
      receipt: untouched,
      payload,
      semantic: {
        status: "unavailable",
        provider: null,
        model: null,
        promptVersion: PROMPT_VERSION,
        payload: payloadSummary,
        latencyMs: 0,
        usage: null,
        findings: [],
        rejectedClaims: 0,
        reason:
          "No semantic provider configured yet (use --semantic-dry-run to inspect redacted payload)",
      },
    };
  }

  if (payload.fileCount === 0) {
    return {
      receipt: untouched,
      payload,
      semantic: {
        status: "not_run",
        provider: input.provider.name,
        model: input.provider.defaultModel,
        promptVersion: PROMPT_VERSION,
        payload: payloadSummary,
        latencyMs: 0,
        usage: null,
        findings: [],
        rejectedClaims: 0,
        reason: "No eligible added diff hunks to audit",
      },
    };
  }

  let auditRes;
  try {
    auditRes = await input.provider.audit(payload, {
      model: input.provider.defaultModel,
      promptVersion: PROMPT_VERSION,
      timeoutMs: input.timeoutMs ?? 30_000,
    });
  } catch (err) {
    return {
      receipt: untouched,
      payload,
      semantic: {
        status: "unavailable",
        provider: input.provider.name,
        model: input.provider.defaultModel,
        promptVersion: PROMPT_VERSION,
        payload: payloadSummary,
        latencyMs: 0,
        usage: null,
        findings: [],
        rejectedClaims: 0,
        reason: err instanceof Error ? err.message : String(err),
      },
    };
  }

  const { accepted, rejectedClaims } = validateProposals(
    auditRes.proposals,
    payload,
  );
  const block: SemanticBlock = {
    status: "ran",
    provider: input.provider.name,
    model: auditRes.model,
    promptVersion: PROMPT_VERSION,
    payload: payloadSummary,
    latencyMs: auditRes.latencyMs,
    usage: auditRes.usage,
    findings: accepted,
    rejectedClaims,
  };
  const out = runRatchet(input.base, block, accepted, {
    enforce: input.enforce,
  });
  return { receipt: out.receipt, semantic: out.semantic, payload };
}
