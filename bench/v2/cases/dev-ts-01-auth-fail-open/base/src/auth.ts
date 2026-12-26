export type TokenResult = { valid: boolean; reason?: string; userId?: string };

export function verifyToken(token: { exp: number; userId: string }, nowSec: number): TokenResult {
  if (!token.userId) {
    return { valid: false, reason: "missing_user" };
  }
  if (token.exp < nowSec) {
    return { valid: false, reason: "expired" };
  }
  return { valid: true, userId: token.userId };
}
