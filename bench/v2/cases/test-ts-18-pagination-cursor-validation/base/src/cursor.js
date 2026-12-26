export function decodeCursor(token) {
  return Buffer.from(token, "base64url").toString("utf8");
}
