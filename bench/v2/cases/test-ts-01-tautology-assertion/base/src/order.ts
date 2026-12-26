export function summarizeOrder(items: number[]) {
  return { total: items.reduce((a, b) => a + b, 0) };
}
