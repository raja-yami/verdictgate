export const MIN_PASSWORD_LENGTH = 8;

export function isStrongPassword(pw: string): boolean {
  return pw.length >= MIN_PASSWORD_LENGTH;
}
