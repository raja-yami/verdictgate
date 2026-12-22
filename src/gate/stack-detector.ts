import { spawnSync } from "node:child_process";
import { join, basename } from "node:path";
import { existsSync as has, readFileSync, readdirSync } from "node:fs";
export function detect(custom?: string) {
  const steps: { name: string; cmd: string }[] = [];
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
  const testFile = (name: string) =>
    /^(?:conftest|test_.*|.*_test)\.py$/.test(name);
  const files = readdirSync(".").filter(testFile);
  if (has("tests"))
    for (const file of readdirSync("tests", { recursive: true }))
      if (testFile(basename(String(file))))
        files.push(join("tests", String(file)));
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
    const nested = files.every((f) => f.startsWith("tests")) && has("tests");
    steps.push({
      name: "unittest",
      cmd: python + " -m unittest discover" + (nested ? " -s tests" : ""),
    });
  }
  if (custom) steps.push({ name: "test", cmd: custom });
  return steps;
}
