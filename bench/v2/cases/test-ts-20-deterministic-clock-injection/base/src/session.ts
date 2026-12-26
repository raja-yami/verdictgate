export function isExpired(expiresAtMs: number): boolean {
  return Date.now() >= expiresAtMs;
}
