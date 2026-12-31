import { spawnSync } from "node:child_process";
import { join, basename, dirname, relative } from "node:path";
import { existsSync as has, readFileSync, readdirSync } from "node:fs";
import type { Category } from "../types";
export function categoryOf(name: string): Category {
  if (["typecheck", "tsc", "mypy", "pyright"].includes(name))
    return "typecheck";
  if (["lint", "eslint", "biome", "ruff", "flake8"].includes(name))
    return "lint";
  if (
    [
      "test",
      "unittest",
      "pytest",
      "vitest",
      "jest",
      "mocha",
      "node --test",
    ].includes(name)
  )
    return "test";
  return "custom";
}
const ignore = new Set(
  ".git node_modules .venv venv env __pycache__ .mypy_cache .pytest_cache .ruff_cache dist build .tox".split(
    " ",
  ),
);
function pythonFiles(dir = ".", files: string[] = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name);
    if (entry.isDirectory() && !ignore.has(entry.name))
      pythonFiles(file, files);
    else if (
      entry.isFile() &&
      /^(?:conftest|test_.*|.*_test)\.py$/.test(entry.name)
    )
      files.push(file);
  }
  return files.sort();
}
function extractSingleExecutable(command: string): string | null {
  const trimmed = command.trim();
  if (!trimmed) return null;
  // Reject compound shell operators or redirections.
  if (/[;&|<>`\n\r]/.test(trimmed)) return null;
  const m = /^(?:"([^"]+)"|'([^']+)'|(\S+))(?:\s|$)/.exec(trimmed);
  const exe = (m?.[1] ?? m?.[2] ?? m?.[3] ?? "").trim();
  return exe || null;
}

export function primaryExecutableForCommand(
  cmd: string,
  cwd = process.cwd(),
): string[] {
  const trimmed = cmd.trim();
  if (!trimmed || /[;&|<>`\n\r]/.test(trimmed)) return [];
  const candidates: string[] = [];
  const direct = extractSingleExecutable(trimmed);
  if (direct) candidates.push(direct);
  const pmRun = /^(?:npm|pnpm|yarn|bun)\s+run\s+([^\s]+)$/.exec(trimmed);
  if (pmRun?.[1]) {
    try {
      const pkgPath = join(cwd, "package.json");
      if (has(pkgPath)) {
        const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
        const script = pkg?.scripts?.[pmRun[1]];
        if (typeof script === "string") {
          const scriptExe = extractSingleExecutable(script);
          if (scriptExe && !candidates.includes(scriptExe)) {
            candidates.push(scriptExe);
          }
        }
      }
    } catch {
      // Unreadable package.json simply yields no script candidate.
    }
  }
  return candidates;
}

export type Step = {
  name: string;
  cmd: string;
  directories?: string[];
  native?: { program: string; args: string[]; input: string };
};
export function detect(custom?: string) {
  const steps: Step[] = [];
  if (has("package.json")) {
    const { scripts = {}, packageManager = "" } = JSON.parse(
      readFileSync("package.json", "utf8"),
    );
    const pm =
      /^(npm|pnpm|yarn|bun)@/.exec(packageManager)?.[1] ??
      (has("pnpm-lock.yaml")
        ? "pnpm"
        : has("yarn.lock")
          ? "yarn"
          : has("bun.lock") || has("bun.lockb")
            ? "bun"
            : "npm");
    for (const name of ["typecheck", "lint", "test"])
      if (scripts[name] && !(custom && name === "test"))
        steps.push({ name, cmd: pm + " run " + name });
  }
  const py = has("pyproject.toml")
    ? readFileSync("pyproject.toml", "utf8")
    : "";
  const files = pythonFiles();
  let unit = false,
    imported = false;
  for (const file of files) {
    const body = readFileSync(file, "utf8");
    unit ||= /^\s*(?:from|import)\s+unittest\b|\bunittest\.TestCase\b/m.test(
      body,
    );
    imported ||=
      /^(?:\s*)(?:from|import)\s+pytest\b/m.test(body) ||
      basename(file) === "conftest.py";
  }
  const pytest =
    has("pytest.ini") ||
    has("conftest.py") ||
    /^\s*\[tool\.pytest[.\]]|["']pytest(?:["'\s<>=!~\[])|^\s*pytest\s*=/im.test(
      py,
    ) ||
    (has("requirements.txt") &&
      /^\s*pytest\b/m.test(readFileSync("requirements.txt", "utf8"))) ||
    imported ||
    (!unit && files.length > 0);
  if (/\bmypy\b/.test(py) || has("mypy.ini"))
    steps.push({ name: "mypy", cmd: "mypy ." });
  if (/\bruff\b/.test(py) || has("ruff.toml"))
    steps.push({ name: "ruff", cmd: "ruff check ." });
  if (!custom && pytest) steps.push({ name: "pytest", cmd: "pytest -q" });
  if (!custom && !pytest && unit) {
    const python = ["python", "python3"].find(
      (p) => spawnSync(p, ["--version"], { windowsHide: true }).status === 0,
    );
    if (!python) throw Error("Python interpreter unavailable");
    // Isolate non-package roots to allow equal test module names.
    const groups = new Map<string, string[]>();
    for (const file of files) {
      let dir = dirname(file);
      while (dir !== "." && has(join(dir, "__init__.py"))) dir = dirname(dir);
      if (!groups.has(dir)) groups.set(dir, []);
      groups.get(dir)!.push(file);
    }
    for (const [dir, targets] of groups) {
      const modules = targets.map((f) =>
        relative(dir, f).replace(/\.py$/, "").replace(/[\\/]/g, "."),
      );
      const driver = [
        "import json,sys,unittest",
        "root, names = json.load(sys.stdin)",
        "sys.path.insert(0,root)",
        "suite=unittest.defaultTestLoader.loadTestsFromNames(names)",
        "result=unittest.TextTestRunner().run(suite)",
        "sys.exit(0 if result.wasSuccessful() else 1)",
      ].join("\n");
      steps.push({
        name: "unittest",
        cmd: python + " -c <unittest loader>",
        directories: [
          ...new Set(targets.map((f) => dirname(f).replaceAll("\\", "/"))),
        ],
        native: {
          program: python,
          args: ["-c", driver],
          input: JSON.stringify([dir, modules]),
        },
      });
    }
  }
  if (custom) steps.push({ name: "test", cmd: custom });
  return steps.map((step) => ({ ...step, category: categoryOf(step.name) }));
}
