import { basename } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import type { Config } from "./types";
export function config(external?: string): Config {
  const path = external ?? ".verdictgate.json";
  let data;
  try {
    data =
      external !== undefined || existsSync(path)
        ? JSON.parse(readFileSync(path, "utf8"))
        : {};
  } catch (e) {
    throw Error(
      "Cannot read config " +
        basename(path) +
        ": " +
        (e instanceof SyntaxError ? "invalid JSON" : String(e)),
    );
  }
  const result = {
    allowlist: ["tests/fixtures/**"],
    timeoutMs: 60000,
    ...data,
  };
  if (
    !data ||
    typeof data !== "object" ||
    Array.isArray(data) ||
    Object.keys(data).some(
      (k) => !["allowlist", "timeoutMs", "testCommand"].includes(k),
    ) ||
    !Array.isArray(result.allowlist) ||
    !result.allowlist.every(
      (v: unknown) => typeof v === "string" && v.length,
    ) ||
    !Number.isInteger(result.timeoutMs) ||
    result.timeoutMs < 1 ||
    result.timeoutMs > 2147483647 ||
    ("testCommand" in result &&
      (typeof result.testCommand !== "string" || !result.testCommand.trim()))
  )
    throw Error("Invalid " + path);
  return result;
}
