export function formatLineItem(label: string, cents: number): string {
  const formatted = `$${(cents / 100).toFixed(2)}`;
  return `${label}: ${formatted}`;
}
