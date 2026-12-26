# VerdictGate 0.3.1

This release addresses white-box and red-team audit findings on `0.3.0`. The CLI remains local on Node.js 20+ with zero runtime dependencies, and JSON v1 stays capped at 768 UTF-8 bytes including the trailing newline.

## Security & Execution Evidence

- Config changes are detected even when filename casing differs. Gate path checks handle Windows separators, UNC paths, and real symlink targets.
- Log buffering preserves stream order so summaries and failures are not duplicated. Parsers handle invalid numeric XML entities and errors raised as gate processes terminate.
- Redaction covers secrets and private paths across reports, including test identifiers. CLI errors under Schema v2 still emit valid Schema v2 payloads. Duplicate findings are deduplicated before counting.
- Glob patterns with `**/` respect directory boundaries. Policy-change and freshness checks tighten detection of weakened verification settings.

## Test-Change Scanning

Assertion matching accounts for the enclosing test function. Moving checks into another test, self-comparisons, no-op `catch` blocks, and unconditional `return` statements before assertions are now flagged. The lexer handles regex literals, template expressions, multiline lint comments, and Python assertion forms.

`CONDITIONAL_ASSERTION` warns when an assertion is guarded by an environment variable such as `process.env.CI` or `os.getenv("CI")`. `--strict` blocks this warning — verify that tests still run the required checks outside CI.

## Parsers & Manifests

JUnit handles `>` characters inside attributes and avoids double-counting nested suites. TAP 13 and 14 separate streams, accept descriptions without a hyphen, verify YAML indentation, and omit line/column numbers from location IDs.

Missing test gates or gates reporting no test IDs mark all baseline IDs as missing. `manifest update` exits `2` when a test gate fails or emits no IDs. After upgrading, review any TAP ID changes before accepting `verdictgate manifest update`.

## Workspaces & Git

Decorative manifests and excluded paths no longer create phantom packages. Wildcard coverage follows per-package path filters and respects required categories. When all gates are filtered out, check the warnings and `coverage.complete`. Schema v2 records submodules across worktree, index, and commit ranges.

Large blob checks sample the first 8 KiB to detect NUL bytes. Reformatted renames keep line pairs except on protected old paths. Excluded files do not add size-limit warnings.

Repository test timeout increased to 180 seconds. Scanning remains structural — review dynamic helpers and ambiguous syntax manually.
