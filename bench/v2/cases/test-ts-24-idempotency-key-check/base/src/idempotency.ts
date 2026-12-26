export type Entry = { payloadHash: string; receiptId: string };

export function checkIdempotency(store: Map<string, Entry>, key: string): string | null {
  return store.get(key)?.receiptId ?? null;
}
