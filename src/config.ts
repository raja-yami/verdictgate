import { basename } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import type { Config, Waiver } from "./types";
import { registry, nonWaivableRules } from "./scanner/registry";

function isValidIsoDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

function isSafeRelativePattern(p: string): boolean {
  if (!p || p.startsWith("/") || /^[a-zA-Z]:/.test(p)) return false;
  const parts = p.replaceAll("\\", "/").split("/");
  return !parts.some((seg) => seg === "..");
}

function validateWaivers(raw: unknown): raw is Waiver[] {
  if (!Array.isArray(raw)) return false;
  for (const w of raw) {
    if (!w || typeof w !== "object" || Array.isArray(w)) return false;
    const obj = w as Record<string, unknown>;
    if (
      Object.keys(obj).some(
        (k) => !["rule", "path", "reason", "expiresOn"].includes(k),
      )
    )
      return false;
    if (
      typeof obj.rule !== "string" ||
      obj.rule === "*" ||
      !(obj.rule in registry) ||
      nonWaivableRules.has(obj.rule)
    )
      return false;
    if (typeof obj.path !== "string" || !isSafeRelativePattern(obj.path.trim()))
      return false;
    if (typeof obj.reason !== "string" || !obj.reason.trim()) return false;
    if (
      "expiresOn" in obj &&
      obj.expiresOn !== undefined &&
      (typeof obj.expiresOn !== "string" || !isValidIsoDate(obj.expiresOn))
    )
      return false;
  }
  return true;
}

const allowedKeys = [
  "allowlist",
  "timeoutMs",
  "testCommand",
  "waivers",
  "allowedLintDisables",
];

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
    Object.keys(data).some((k) => !allowedKeys.includes(k)) ||
    !Array.isArray(result.allowlist) ||
    !result.allowlist.every(
      (v: unknown) => typeof v === "string" && v.length,
    ) ||
    !Number.isInteger(result.timeoutMs) ||
    result.timeoutMs < 1 ||
    result.timeoutMs > 2147483647 ||
    ("testCommand" in result &&
      (typeof result.testCommand !== "string" || !result.testCommand.trim())) ||
    ("waivers" in result &&
      result.waivers !== undefined &&
      !validateWaivers(result.waivers)) ||
    ("allowedLintDisables" in result &&
      result.allowedLintDisables !== undefined &&
      (!Array.isArray(result.allowedLintDisables) ||
        !result.allowedLintDisables.every(
          (v: unknown) => typeof v === "string" && v.trim().length > 0,
        )))
  )
    throw Error("Invalid " + path);
  return result;
}
