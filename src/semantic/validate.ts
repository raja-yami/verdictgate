// Strict validation of untrusted model proposals. Anything that does not
// cite an added line that was actually sent is rejected (anti-hallucination).
import {
  SEMANTIC_RULES,
  type EgressPayload,
  type SemanticConfidence,
  type SemanticFinding,
  type SemanticRule,
} from "./types";

export const MAX_PROPOSALS = 10;
export const MAX_QUOTE_CHARS = 200;
export const MAX_RATIONALE_CHARS = 500;
export const MIN_QUOTE_CHARS = 3;

const PROPOSAL_KEYS = ["rule", "file", "line", "quote", "confidence", "rationale"];
const RULES = new Set<string>(SEMANTIC_RULES);
const CONFIDENCE = new Set<string>(["low", "medium", "high"]);

const ANSI_CSI = /\u001b\[[0-?]*[ -/]*[@-~]/g;
const ANSI_OSC = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?/g;
const ANSI_OTHER = /\u001b[@-_]/g;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
const BIDI_AND_INVISIBLE = /[\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

/** Strip ANSI escapes, control and bidi characters; collapse and cap length. */
export function sanitizeText(input: string, max: number): string {
  const s = input
    .replace(ANSI_OSC, "")
    .replace(ANSI_CSI, "")
    .replace(ANSI_OTHER, "")
    .replace(/[\t\n\r\v\f]/g, " ")
    .replace(CONTROL, "")
    .replace(BIDI_AND_INVISIBLE, "")
    .replace(/\s+/g, " ")
    .trim();
  const chars = [...s];
  return chars.length > max ? chars.slice(0, max - 1).join("") + "\u2026" : s;
}

const normWs = (s: string) => s.replace(/\s+/g, " ").trim();

export type ValidationResult = {
  accepted: SemanticFinding[];
  rejectedClaims: number;
};

function addedLineIndex(payload: EgressPayload): Map<string, Map<number, string>> {
  const index = new Map<string, Map<number, string>>();
  for (const f of payload.files) {
    const lines = new Map<number, string>();
    for (const h of f.hunks)
      for (const l of h.lines) if (l.added) lines.set(l.line, l.text);
    index.set(f.path, lines);
  }
  return index;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function validateOne(
  raw: unknown,
  index: Map<string, Map<number, string>>,
): SemanticFinding | null {
  if (!isPlainObject(raw)) return null;
  const keys = Object.keys(raw);
  if (keys.length !== PROPOSAL_KEYS.length) return null;
  if (keys.some((k) => !PROPOSAL_KEYS.includes(k))) return null;
  const { rule, file, line, quote, confidence, rationale } = raw;
  if (typeof rule !== "string" || !RULES.has(rule)) return null;
  if (typeof file !== "string") return null;
  if (typeof line !== "number" || !Number.isInteger(line) || line < 1)
    return null;
  if (typeof quote !== "string" || typeof rationale !== "string") return null;
  if (typeof confidence !== "string" || !CONFIDENCE.has(confidence))
    return null;
  const lines = index.get(file);
  const text = lines?.get(line);
  if (text === undefined) return null; // file not sent, or not an added line
  const cleanQuote = sanitizeText(quote, MAX_QUOTE_CHARS);
  const cleanRationale = sanitizeText(rationale, MAX_RATIONALE_CHARS);
  if (cleanQuote.replace(/\s/g, "").length < MIN_QUOTE_CHARS) return null;
  if (cleanQuote.endsWith("\u2026")) return null; // over-long quote
  if (!cleanRationale) return null;
  if (!normWs(text).includes(normWs(cleanQuote))) return null;
  return {
    rule: rule as SemanticRule,
    file,
    line,
    quote: cleanQuote,
    confidence: confidence as SemanticConfidence,
    rationale: cleanRationale,
    severity: "review",
    source: "semantic",
  };
}

export function validateProposals(
  raw: unknown,
  payload: EgressPayload,
): ValidationResult {
  if (!Array.isArray(raw))
    return { accepted: [], rejectedClaims: raw == null ? 0 : 1 };
  const index = addedLineIndex(payload);
  const accepted: SemanticFinding[] = [];
  const seen = new Set<string>();
  let rejectedClaims = Math.max(0, raw.length - MAX_PROPOSALS);
  for (const item of raw.slice(0, MAX_PROPOSALS)) {
    const finding = validateOne(item, index);
    const key = finding && `${finding.rule}\0${finding.file}\0${finding.line}`;
    if (!finding || !key || seen.has(key)) {
      rejectedClaims++;
      continue;
    }
    seen.add(key);
    accepted.push(finding);
  }
  return { accepted, rejectedClaims };
}
