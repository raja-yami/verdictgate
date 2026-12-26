export type ParseResult =
  | { ok: true; value: unknown }
  | { ok: false; code: "MALFORMED_JSON" };

export function safeParse(raw: string): ParseResult {
  return { ok: true, value: JSON.parse(raw) };
}
