import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
  Category,
  CheatFinding,
  Config,
  GateResult,
  PackageCoverage,
} from "../types";
import { normalizePath } from "./../scanner/glob";
import { failed } from "../reporter/receipt";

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
): string {
  const norm = normalizePath(file);
  let dir = dirname(norm).replaceAll("\\", "/");
  if (dir === ".") dir = "";
  while (dir) {
    if (declaredDirs.has(dir)) return dir;
    if (MANIFESTS.some((m) => existsSync(join(repoRoot, dir, m)))) return dir;
    const parent = dirname(dir).replaceAll("\\", "/");
    if (parent === dir || parent === ".") break;
    dir = parent;
  }
  return "root";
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
  for (const file of changedFiles) {
    changedSet.add(findPackageForFile(file, repoRoot, declaredDirs));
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
  for (const g of gates) {
    if (!g.category || failed(g)) continue;
    const targets = g.packages?.length
      ? g.packages
      : [normalizePackage(g.cwd)];
    let set = coveredByCategory.get(g.category);
    if (!set) {
      set = new Set<string>();
      coveredByCategory.set(g.category, set);
    }
    for (const t of targets) {
      if (t === "*") {
        for (const cp of changedPackages) set.add(cp);
      } else {
        set.add(normalizePackage(t));
      }
    }
  }

  const verifiedPackages = changedPackages.filter((pkg) =>
    requiredForPkg.every((cat) => coveredByCategory.get(cat)?.has(pkg)),
  );
  const verifiedSet = new Set(verifiedPackages);
  const unverifiedPackages = changedPackages.filter(
    (pkg) => !verifiedSet.has(pkg),
  );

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
  const rootTestGateRan = gates.some(
    (g) =>
      g.category === "test" &&
      (g.packages?.length ? g.packages : [normalizePackage(g.cwd)]).some(
        (p) => p === "*" || normalizePackage(p) === "root",
      ),
  );
  const onlyRootCoveredOrNoRunner =
    unverifiedPackages.length === 1 &&
    unverifiedPackages[0] === "root" &&
    (noTestGateEmitted || rootTestGateRan) &&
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
    },
    findings,
  };
}
