export type UserRecord = { id: string; active: boolean };

export function parseUser(raw: string): UserRecord {
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("Expected object");
  }
  return { id: "", active: false };
}
