export function formatProgress(ratio: number): string {
  const pct = Math.min(100, Math.max(0, Math.round(ratio * 100)));
  return `${pct}%`;
}
