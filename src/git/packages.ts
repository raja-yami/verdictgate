import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
  Category,
  CheatFinding,
  Config,
  GateResult,
  PackageCoverage,
  PackageReason,
} from "../types";
import { matchGlob, normalizePath } from "./../scanner/glob";
import { failed } from "../reporter/receipt";
import { classifyLegacyGate } from "../gate/failure";

const MANIFESTS = [
  "package.json",
  "pyproject.toml",
  "setup.cfg",
  "Cargo.toml",
  "go.mod",
  "pom.xml",
  "build.gradle",
  "build.gradle.kts",
];

export function normalizePackage(dir?: string): string {
  if (!dir) return "root";
  const clean = normalizePath(dir.trim()).replace(/\/+$/, "");
  return !clean || clean === "." ? "root" : clean;
}

export function findPackageForFile(
  file: string,
  repoRoot: string,
  declaredDirs: Set<string>,
  allow: string[] = [],
): string {
  const norm = normalizePath(file);
  let dir = dirname(norm).replaceAll("\\", "/");
  if (dir === ".") dir = "";
  while (dir) {
    if (declaredDirs.has(dir)) return dir;
    if (
      MANIFESTS.some((m) => {
        const path = join(repoRoot, dir, m);
        if (allow.some((p) => matchGlob(p, dir + "/" + m)) || !existsSync(path))
          return false;
        if (m !== "package.json") return true;
        try {
          const obj = JSON.parse(readFileSync(path, "utf8"));
          return [
            "scripts",
            "dependencies",
            "devDependencies",
            "peerDependencies",
            "optionalDependencies",
            "main",
            "exports",
            "bin",
            "workspaces",
          ].some((k) => k in obj);
        } catch {
          return true;
        }
      })
    )
      return dir;
    const parent = dirname(dir).replaceAll("\\", "/");
    if (parent === dir || parent === ".") break;
    dir = parent;
  }
  return "root";
}

function resolveGateTargets(
  g: GateResult,
  config: Config,
  attribution: Map<string, string>,
  changedPackages: string[],
): string[] {
  const targets = g.packages?.length ? g.packages : [normalizePackage(g.cwd)];
  const resolved: string[] = [];
  for (const t of targets) {
    if (t === "*") {
      const paths = config.gates?.find(
        (step) => step.name.toLowerCase() === g.name.toLowerCase(),
      )?.paths;
      if (paths?.length) {
        for (const [f, pkg] of attribution) {
          if (paths.some((p) => matchGlob(p, f))) resolved.push(pkg);
        }
      } else {
        for (const cp of changedPackages) resolved.push(cp);
      }
    } else {
      resolved.push(normalizePackage(t));
    }
  }
  return resolved;
}

function asciiSort(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function computePackageCoverage(
  changedFiles: string[],
  repoRoot: string,
  config: Config,
  gates: GateResult[],
  noTestGateEmitted: boolean,
): { coverage: PackageCoverage; findings: CheatFinding[] } {
  const declaredDirs = new Set<string>();
  for (const g of config.gates ?? []) {
    const pkg = normalizePackage(g.cwd);
    if (pkg !== "root") declaredDirs.add(pkg);
    for (const p of g.packages ?? []) {
      const np = normalizePackage(p);
      if (np !== "*" && np !== "root") declaredDirs.add(np);
    }
  }

  const changedSet = new Set<string>();
  const attribution = new Map<string, string>();
  for (const file of changedFiles) {
    if (config.allowlist.some((p) => matchGlob(p, file))) continue;
    const pkg = findPackageForFile(
      file,
      repoRoot,
      declaredDirs,
      config.allowlist,
    );
    attribution.set(file, pkg);
    changedSet.add(pkg);
  }
  if (changedSet.size === 0) changedSet.add("root");
  const changedPackages = [...changedSet].sort();

  const executedCategories = new Set<Category>();
  for (const g of gates) {
    if (g.category) executedCategories.add(g.category);
  }
  const missingRequiredGates = (config.requiredGates ?? []).filter(
    (cat) => !executedCategories.has(cat),
  );

  // Determine which packages are verified by test gates (or all requiredGates if declared).
  const requiredForPkg: Category[] = config.requiredGates?.length
    ? config.requiredGates
    : ["test"];
  const coveredByCategory = new Map<Category, Set<string>>();
  const failuresByCatPkg = new Map<string, GateResult[]>();
  const rootRan = new Set<Category>();
  for (const g of gates) {
    if (!g.category) continue;
    const rawTargets = g.packages?.length ? g.packages : [normalizePackage(g.cwd)];
    if (rawTargets.some((p) => p === "*" || normalizePackage(p) === "root"))
      rootRan.add(g.category);
    const resolvedTargets = resolveGateTargets(
      g,
      config,
      attribution,
      changedPackages,
    );
    if (failed(g)) {
      for (const pkg of resolvedTargets) {
        const key = `${g.category}\0${pkg}`;
        let list = failuresByCatPkg.get(key);
        if (!list) {
          list = [];
          failuresByCatPkg.set(key, list);
        }
        list.push(g);
      }
      continue;
    }
    let set = coveredByCategory.get(g.category);
    if (!set) {
      set = new Set<string>();
      coveredByCategory.set(g.category, set);
    }
    for (const pkg of resolvedTargets) set.add(pkg);
  }

  const verifiedPackages = changedPackages.filter((pkg) =>
    requiredForPkg.every((cat) => coveredByCategory.get(cat)?.has(pkg)),
  );
  const verifiedSet = new Set(verifiedPackages);
  const unverifiedPackages = changedPackages.filter(
    (pkg) => !verifiedSet.has(pkg),
  );

  const reasonSet = new Set<PackageReason>();
  for (const pkg of unverifiedPackages) {
    for (const cat of requiredForPkg) {
      if (coveredByCategory.get(cat)?.has(pkg)) continue;
      if (!executedCategories.has(cat)) {
        reasonSet.add(`package_unverified:gate_missing:${cat}`);
        continue;
      }
      const failures = failuresByCatPkg.get(`${cat}\0${pkg}`);
      if (!failures || failures.length === 0) {
        reasonSet.add(`package_unverified:not_covered:${cat}`);
        continue;
      }
      for (const fg of failures) {
        const kind = classifyLegacyGate(fg).failureKind;
        if (kind === "spawn_error" || kind === "timeout" || kind === "crash") {
          reasonSet.add(`package_unverified:${kind}`);
        } else {
          reasonSet.add(`package_unverified:gate_failed:${cat}`);
        }
      }
    }
  }
  const packageReasons = [...reasonSet].sort(asciiSort);

  const findings: CheatFinding[] = [];
  for (const cat of missingRequiredGates) {
    findings.push({
      file: ".",
      line: 1,
      rule: "REQUIRED_GATE_MISSING",
      severity: "block",
      message: `Required gate category "${cat}" was not executed`,
    });
  }

  const requireChanged = config.coverage?.requireChangedPackages === true;
  const rootCovered = requiredForPkg.every((cat) => rootRan.has(cat));
  const onlyRootCoveredOrNoRunner =
    unverifiedPackages.length === 1 &&
    unverifiedPackages[0] === "root" &&
    ((noTestGateEmitted && !config.requiredGates?.length) || rootCovered) &&
    !requireChanged;

  if (unverifiedPackages.length > 0 && !onlyRootCoveredOrNoRunner) {
    findings.push({
      file: unverifiedPackages[0] === "root" ? "." : unverifiedPackages[0],
      line: 1,
      rule: "UNVERIFIED_PACKAGE",
      severity: requireChanged ? "block" : "warn",
      message: `Unverified changed packages: ${unverifiedPackages.join(", ")}`,
    });
  }

  return {
    coverage: {
      changedPackages,
      verifiedPackages,
      unverifiedPackages,
      missingRequiredGates,
      complete:
        unverifiedPackages.length === 0 && missingRequiredGates.length === 0,
      packageReasons,
    },
    findings,
  };
}
