import { homedir } from "node:os";
const home = homedir()
  .replace(/[.*+?^$()|[\]{}]/g, "\\$&")
  .replace(/[\\/]/g, "[\\\\/]");
const userPath =
  home.length > 5
    ? new RegExp(
        home + "(?=[\\\\/\\s'\"),:;} >\\]]|$)",
        process.platform === "win32" ? "gi" : "g",
      )
    : null;
const masked = "[REDACTED]";
export function redact(s: string) {
  return (userPath ? s.replace(userPath, "~") : s)
    .replace(
      /(\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:)[^@\s/]+(@)/gi,
      "$1" + masked + "$2",
    )
    .replace(
      /(?:[A-Za-z]:[\\/]Users|\/Users|\/home)[\\/][^\\/\s"',;:)}>\]]+/gi,
      "~",
    )
    .replace(/\b(Bearer|Basic)\s+[^\s"',;]+/gi, "$1 " + masked)
    .replace(
      /\b(?:sk-[\w-]{8,}|gh[pousr]_[\w-]+|github_pat_[\w-]+|npm_[\w-]+|(?:AKIA|ASIA)[0-9A-Z]{16})/g,
      masked,
    )
    .replace(
      /((?:--|\b)(?:password|passwd|secret|token|api_?key)\b["']?\s*[:=]\s*|--(?:token|password)\s+)(?:"[^"\n]*"|'[^'\n]*'|[^\s,;"']+)/gi,
      "$1" + masked,
    );
}
export function sanitize<T>(data: T): T {
  return JSON.parse(
    JSON.stringify(data, (_key, v) => (typeof v === "string" ? redact(v) : v)),
  );
}
