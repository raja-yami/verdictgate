export function resetPassword(userId: string, log: string[]) {
  log.push(`RESET:${userId}`);
  return { ok: true };
}
