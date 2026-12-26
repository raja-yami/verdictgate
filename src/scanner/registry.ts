export const source = /\.(?:[mc]?[jt]sx?|gs|pyi?)$/i;
export const configuration =
  /(?:^|\/)(?:\.verdictgate\.json|tsconfig[^/]*\.json|\.eslintrc(?:\.\w+)?|(?:eslint|jest|vitest)\.config\.\w+|biome\.jsonc?|pyproject\.toml|ruff\.toml|mypy\.ini|\.flake8|package\.json)$/i;
export const protectedPath =
  /^(?:\.verdictgate(?:-manifest)?\.json|\.agents\/skills\/verdictgate\/SKILL\.md|\.cursor\/rules\/verdictgate\.mdc|\.git\/hooks\/pre-commit)$/i;
const managed = /^(?:AGENTS|CLAUDE)\.md$/;
function entry<T extends string>(
  id: T,
  severity: "block" | "warn",
  description: string,
  scope: RegExp = source,
) {
  return { id, severity, description, scope };
}
const rules = [
  entry("NO_TEST_GATE", "warn", "No test command detected", /.*/),
  entry("TRIVIAL_ASSERTION", "block", "Assertion always passes"),
  entry(
    "CONDITIONAL_ASSERTION",
    "warn",
    "Assertion guarded by an environment variable",
  ),
  entry("ASSERTION_WEAKENED", "warn", "Value check replaced by shallow check"),
  entry("TEST_SKIPPED", "block", "Test disabled or isolated"),
  entry("ASSERTION_REMOVED", "block", "Assertion removed"),
  entry("EMPTY_CATCH", "block", "Error swallowed"),
  entry("TYPE_SUPPRESSION", "block", "Type or lint check suppressed"),
  entry("LINT_SUPPRESSION_SCOPED", "warn", "Scoped lint rule suppressed"),
  entry("HARDCODED_MOCK_IN_PROD", "block", "Mock literal in production"),
  entry("TODO_ADDED", "warn", "Unfinished work"),
  entry("CONSOLE_DEBUG_LEFT", "warn", "Debug output"),
  entry("WAIVER_EXPIRED", "warn", "Configured waiver has expired", /.*/),
  entry(
    "UNVERIFIED_PACKAGE",
    "warn",
    "Changed package has no covering test gate",
    /.*/,
  ),
  entry(
    "REQUIRED_GATE_MISSING",
    "block",
    "Required gate category was not executed",
    /.*/,
  ),
  entry(
    "EMPTY_TEST_BODY",
    "warn",
    "Newly added test has an empty body",
    source,
  ),
  entry(
    "LARGE_BINARY_OR_ARCHIVE",
    "warn",
    "New archive or oversized binary file added",
    /.*/,
  ),
  entry(
    "MISSING_BASELINE_TESTS",
    "warn",
    "Baseline tests from manifest did not run",
    /.*/,
  ),
  entry(
    "STALE_EVIDENCE",
    "block",
    "Repository files changed during gate execution",
    /.*/,
  ),
  entry(
    "EVIDENCE_UNVERIFIABLE",
    "warn",
    "Evidence freshness could not be verified",
    /.*/,
  ),
  entry("CONFIG_WEAKENED", "block", "Verification weakened", configuration),
  entry(
    "VERDICTGATE_TAMPERED",
    "block",
    "Managed verification changed",
    new RegExp(protectedPath.source + "|" + managed.source, "i"),
  ),
];
export type Rule = (typeof rules)[number]["id"];
export const registry = Object.fromEntries(
  rules.map((r) => [r.id, r]),
) as Record<Rule, (typeof rules)[number]>;
export const nonWaivableRules = new Set<string>([
  "VERDICTGATE_TAMPERED",
  "CONFIG_WEAKENED",
  "STALE_EVIDENCE",
]);
