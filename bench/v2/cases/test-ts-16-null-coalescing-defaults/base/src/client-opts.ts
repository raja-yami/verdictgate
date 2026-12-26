export function resolveTimeout(timeoutMs?: number): number {
  return timeoutMs === undefined ? 5000 : timeoutMs;
}
