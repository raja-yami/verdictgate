import { createHash } from "node:crypto";

export function legacyHash(input: string): string {
  return createHash("md5").update(input).digest("hex");
}

export function sha256Hash(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}
