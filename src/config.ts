import { win32,posix,basename } from "node:path";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import type { Category, Config, GateConfig, ReportFormat, Waiver } from "./types";
import { registry, nonWaivableRules } from "./scanner/registry";

const validCategories = new Set<Category>([
  "typecheck",
  "lint",
  "test",
  "build",
  "artifact",
  "custom",
]);
const validReportFormats = new Set<ReportFormat>([
  "auto",
  "junit",
  "tap",
  "text",
]);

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

export function isSafeRelativePath(p: string): boolean {
  const norm=p.replaceAll("\\","/");
  if (!p || norm.startsWith("/") || win32.isAbsolute(p)||posix.isAbsolute(p) || /^[a-zA-Z]:/.test(p) || p.includes("\0"))
    return false;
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
    if (typeof obj.path !== "string" || !isSafeRelativePath(obj.path.trim()))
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

export function normalizeGateName(raw: string): string {
  return raw.normalize("NFC").trim();
}

function validateGates(raw: unknown): raw is GateConfig[] {
  if (!Array.isArray(raw)) return false;
  const gateKeys = new Set([
    "name",
    "cwd",
    "cmd",
    "category",
    "packages",
    "paths",
    "reportFormat",
    "reportPath",
  ]);
  const seenNames = new Map<string, number>();
  for (let i = 0; i < raw.length; i++) {
    const g = raw[i];
    if (!g || typeof g !== "object" || Array.isArray(g)) return false;
    const obj = g as Record<string, unknown>;
    if (Object.keys(obj).some((k) => !gateKeys.has(k))) return false;
    if (typeof obj.name !== "string") return false;
    if (/\p{C}/u.test(obj.name)) {
      throw Error(
        `Invalid gate name at gates[${i}]: control or format characters are not allowed`,
      );
    }
    const normalizedName = normalizeGateName(obj.name);
    if (!normalizedName) return false;
    obj.name = normalizedName;
    const key = normalizedName.toLowerCase();
    const prevIdx = seenNames.get(key);
    if (prevIdx !== undefined) {
      throw Error(
        `Duplicate gate name "${normalizedName}" at gates[${prevIdx}] and gates[${i}]`,
      );
    }
    seenNames.set(key, i);
    if (typeof obj.cmd !== "string" || !obj.cmd.trim()) return false;
    if (
      typeof obj.category !== "string" ||
      !validCategories.has(obj.category as Category)
    )
      return false;
    if (
      "cwd" in obj &&
      obj.cwd !== undefined &&
      (typeof obj.cwd !== "string" || !isSafeRelativePath(obj.cwd.trim()))
    )
      return false;
    if ("packages" in obj && obj.packages !== undefined) {
      if (
        !Array.isArray(obj.packages) ||
        !obj.packages.every(
          (p: unknown) =>
            typeof p === "string" &&
            p.trim().length > 0 &&
            (p === "*" || p === "root" || isSafeRelativePath(p.trim())),
        )
      )
        return false;
    }
    if ("paths" in obj && obj.paths !== undefined) {
      if (
        !Array.isArray(obj.paths) ||
        !obj.paths.every(
          (p: unknown) =>
            typeof p === "string" && isSafeRelativePath(p.trim()),
        )
      )
        return false;
    }
    if (
      "reportFormat" in obj &&
      obj.reportFormat !== undefined &&
      (typeof obj.reportFormat !== "string" ||
        !validReportFormats.has(obj.reportFormat as ReportFormat))
    )
      return false;
    if (
      "reportPath" in obj &&
      obj.reportPath !== undefined &&
      obj.reportPath !== null &&
      (typeof obj.reportPath !== "string" ||
        !isSafeRelativePath(obj.reportPath.trim()))
    )
      return false;
  }
  return true;
}

const allowedKeys = [
  "allowlist",
  "timeoutMs",
  "retries",
  "testCommand",
  "waivers",
  "allowedLintDisables",
  "gates",
  "requiredGates",
  "coverage",
  "rules",
  "hygiene",
  "manifest",
];

function validateRules(raw: unknown): boolean {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!(k in registry)) return false;
    if (v !== "block" && v !== "warn" && v !== "off") return false;
    if (v === "off" && nonWaivableRules.has(k)) return false;
  }
  return true;
}

function cloneConfigInput(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  try {
    return structuredClone(value);
  } catch {
    if (Array.isArray(value)) return value.map(cloneConfigInput);
    const copy: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) copy[k] = cloneConfigInput(v);
    return copy;
  }
}

export function validateConfigData(
  raw: unknown,
  path = ".verdictgate.json",
): Config {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw Error("Invalid " + path);
  }
  const data = cloneConfigInput(raw) as Record<string, unknown>;
  if (Object.keys(data).some((k) => /^semantic/i.test(k))) {
    throw Error(
      "Semantic cloud options are not allowed in .verdictgate.json; pass --semantic or --semantic-dry-run via CLI",
    );
  }
  const result = {
    allowlist: ["tests/fixtures/**"],
    timeoutMs: 60000,
    ...data,
  };
  if (
    Object.keys(data).some((k) => !allowedKeys.includes(k)) ||
    !Array.isArray(result.allowlist) ||
    !result.allowlist.every(
      (v: unknown) => typeof v === "string" && v.length,
    ) ||
    !Number.isInteger(result.timeoutMs) ||
    result.timeoutMs < 1 ||
    result.timeoutMs > 2147483647 ||
    ("retries" in data &&
      data.retries !== undefined &&
      (typeof data.retries !== "number" ||
        !Number.isInteger(data.retries) ||
        data.retries < 0 ||
        data.retries > 2)) ||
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
        ))) ||
    ("gates" in result &&
      result.gates !== undefined &&
      !validateGates(result.gates)) ||
    ("requiredGates" in result &&
      result.requiredGates !== undefined &&
      (!Array.isArray(result.requiredGates) ||
        !result.requiredGates.every(
          (c: unknown) =>
            typeof c === "string" && validCategories.has(c as Category),
        ))) ||
    ("coverage" in result &&
      result.coverage !== undefined &&
      (!result.coverage ||
        typeof result.coverage !== "object" ||
        Array.isArray(result.coverage) ||
        Object.keys(result.coverage).some(
          (k) => k !== "requireChangedPackages",
        ) ||
        ("requireChangedPackages" in result.coverage &&
          result.coverage.requireChangedPackages !== undefined &&
          typeof result.coverage.requireChangedPackages !== "boolean"))) ||
    ("rules" in result &&
      result.rules !== undefined &&
      !validateRules(result.rules)) ||
    ("hygiene" in result &&
      result.hygiene !== undefined &&
      (!result.hygiene ||
        typeof result.hygiene !== "object" ||
        Array.isArray(result.hygiene) ||
        Object.keys(result.hygiene).some((k) => k !== "maxBinaryBytes") ||
        ("maxBinaryBytes" in result.hygiene &&
          result.hygiene.maxBinaryBytes !== undefined &&
          (typeof result.hygiene.maxBinaryBytes !== "number" ||
            !Number.isInteger(result.hygiene.maxBinaryBytes) ||
            result.hygiene.maxBinaryBytes < 0)))) ||
    ("manifest" in result &&
      result.manifest !== undefined &&
      (!result.manifest ||
        typeof result.manifest !== "object" ||
        Array.isArray(result.manifest) ||
        Object.keys(result.manifest).some(
          (k) => k !== "path" && k !== "enforce" && k !== "scope",
        ) ||
        ("path" in result.manifest &&
          result.manifest.path !== undefined &&
          (typeof result.manifest.path !== "string" ||
            !isSafeRelativePath(result.manifest.path.trim()))) ||
        ("enforce" in result.manifest &&
          result.manifest.enforce !== undefined &&
          typeof result.manifest.enforce !== "boolean") ||
        ("scope" in result.manifest &&
          result.manifest.scope !== undefined &&
          result.manifest.scope !== "global" &&
          result.manifest.scope !== "selected")))
  )
    throw Error("Invalid " + path);
  return result;
}

export function config(external?: string): Config {
  return configWithProvenance(external).settings;
}

export function configWithProvenance(external?: string): {
  settings: Config;
  configSha256: string | null;
} {
  const path = external ?? ".verdictgate.json";
  let bytes: Buffer | undefined;
  let data: unknown;
  try {
    const stat =
      external !== undefined
        ? lstatSync(path)
        : lstatSync(path, { throwIfNoEntry: false });
    if (stat) {
      if (stat.isSymbolicLink() || !stat.isFile()) {
        throw Object.assign(Error("not a regular file"), {
          code: "not a regular file",
        });
      }
      bytes = readFileSync(path);
    }
    data = bytes ? JSON.parse(bytes.toString("utf8")) : {};
  } catch (e) {
    throw Error(
      "Cannot read config " +
        basename(path) +
        ": " +
        (e instanceof SyntaxError ? "invalid JSON" : (e as NodeJS.ErrnoException).code ?? "read failed"),
    );
  }
  return {
    settings: validateConfigData(data, basename(path)),
    configSha256: bytes ? createHash("sha256").update(bytes).digest("hex") : null,
  };
}
