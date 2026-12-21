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
  const pytest =
    has("pytest.ini") ||
    has("conftest.py") ||
    /^\s*\[tool\.pytest[.\]]|["']pytest(?:["'\s<>=!~\[])|^\s*pytest\s*=/im.test(
      py,
    ) ||
    (has("requirements.txt") &&
      /^\s*pytest\b/m.test(readFileSync("requirements.txt", "utf8"))) ||
    readdirSync(".").some(testFile) ||
    (has("tests") &&
      readdirSync("tests", { recursive: true }).some((f) =>
        testFile(String(f).split(/[\\/]/).pop()!),
      ));
  if (/\bmypy\b/.test(py) || has("mypy.ini"))
    steps.push({ name: "mypy", cmd: "mypy ." });
  if (/\bruff\b/.test(py) || has("ruff.toml"))
    steps.push({ name: "ruff", cmd: "ruff check ." });
  if (!custom && pytest) steps.push({ name: "pytest", cmd: "pytest -q" });
  if (custom) steps.push({ name: "test", cmd: custom });
  return steps;
}
