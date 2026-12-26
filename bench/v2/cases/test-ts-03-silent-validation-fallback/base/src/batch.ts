export type BatchResult = { valid: boolean; items: string[] };

export function validateBatchOrders(
  raw: string,
  parse: (s: string) => string[],
  onMetric: (name: string) => void,
): BatchResult {
  const items = parse(raw);
  return { valid: true, items };
}
