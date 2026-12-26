# VerdictGate 0.3.0

Minor release built on `v0.2.1` (`8c981ec`) while preserving **0 runtime dependencies**, 100% local and deterministic execution, cross-OS support (Ubuntu, Windows, macOS), and backwards compatibility for the JSON v1 contract (`<= 768` UTF-8 bytes including LF).

## Summary of Changes

| ID / Area | Change | Impact |
| --- | --- | --- |
| `--strict` bug fix | Promote `warn -> block` **before** tallying counters in `src/reporter/receipt.ts` | Eliminates double-counting (`blockers: 1, warnings: 0`); `originalSeverity` recorded in Schema v2 |
| Empty `--staged` / `--base` | Short-circuit `PASS` (`note: "No staged changes"` / `"No changes against base"`) when 0 files changed and `HEAD` is valid | Removes false `NO_TEST_GATE` on clean indexes; unborn empty indexes still return `ERROR` |
| Scoped Waivers & Anti-Tamper | `waivers[]` (`rule`, `path`, `reason`, `expiresOn`) with strict validation rejecting `"*"` wildcards and non-waivable rules | Targeted waivers with `summary.waived` & `WAIVER_EXPIRED`; waiver edits in diff trigger `VERDICTGATE_TAMPERED` + `CONFIG_WEAKENED` |
| Lint Suppression Split | Split `TYPE_SUPPRESSION` (`block`) from `LINT_SUPPRESSION_SCOPED` (`warn`) + `allowedLintDisables` | Scoped `eslint-disable-next-line @next/next/no-img-element` is no longer blocked as a type bypass; unscoped & `@typescript-eslint/no-explicit-any` still block |
| VG-01 Workspace Coverage | `gates[]` (`cwd`, `cmd`, `category`, `packages`, `paths`, `reportFormat`, `reportPath`), `requiredGates`, `coverage.requireChangedPackages`, and `src/git/packages.ts` | No automatic execution of subpackage scripts; uncovered changed packages appear in `unverifiedPackages` (`UNVERIFIED_PACKAGE`) |
| VG-02 Zero-Dep Syntax Parser | `src/scanner/parser/js-ts.ts` & `python.ts` (linear bounded) + `.gs` support | Import-only edits and `test(...) -> test.only(...)` no longer emit false `ASSERTION_REMOVED`; catches multiline & cross-hunk assertions; falls back to `parseConfidence: "heuristic"` |
| VG-03 EOL & Reformat Normalization | `src/scanner/diff-normalize.ts` | `LF <-> CRLF` switches and re-indentation of unchanged lines produce 0 false findings (`core.autocrlf=false/true`) |
| VG-04 Accurate `failedTestIds` | `src/gate/parsers/text.ts` + `junit.ts` + `tap.ts` | Filters summary headers, preserves long/spaced/Unicode names, disambiguates duplicates across files, surfaces module-load errors, parses JUnit XML & TAP v13/14 without double-counting, adds anti-stale `reportPath` guard |
| VG-05 `EMPTY_TEST_BODY` & Hygiene | Detects newly added empty test bodies (including single-line Python suites) + `LARGE_BINARY_OR_ARCHIVE` (`hygiene.maxBinaryBytes`) | Catches empty placeholder tests without blocking helpers/smoke tests; flags new archives and oversized binaries |
| Optional Baseline Manifest | `verdictgate manifest update` & `--check-manifest` (`MISSING_BASELINE_TESTS`) | Catches silently dropped baseline test IDs when structured parsers are active |
| Evidence Freshness Guard | `src/git/freshness.ts` + `STALE_EVIDENCE` (`block`) | Rejects `PASS` if repository files mutate during gate execution (excludes `__pycache__`, `*.pyc`, common caches, and `reportPath`) |
| Batch Git Object Reader | `src/git/batch.ts` (`--batch-check` + `--batch`) and batched `git diff` per stage | **34.4x–47.8x** speedup on Windows for 100–1,000 files |
| Timeout Process-Tree & Submodules | Reap wait after `taskkill /T /F` / `process.kill(-pid, 'SIGKILL')` and `160000` detection in `src/git/scope.ts` | Prevents grandchild writes after timeout; submodules recorded in `coverage.submodulesDetected` without crashing |
| VG-06 Schema v2 & Single-Run | `--json --schema 2` (`src/reporter/schema-v2.ts`) + single-run `--report-full` | Full structured receipt with identical `diffSha256` across stdout and file; v1 stays `<= 768 B` UTF-8 |

## `git cat-file --batch` Benchmark (Windows, `node bench/git-batch.mjs`)

| Files | Per-file p50 | Per-file p95 | Per-file Peak RSS | Batch p50 | Batch p95 | Batch Peak RSS | Speedup |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 | 17360.7 ms | 20867.1 ms | 47.9 MB | 504.6 ms | 516.9 ms | 48.0 MB | **34.4x** |
| 500 | 81072.8 ms | 81072.8 ms | 48.2 MB | 1960.4 ms | 2006.6 ms | 48.6 MB | **41.4x** |
| 1000 | 174712.9 ms | 174712.9 ms | 49.5 MB | 3652.9 ms | 3907.9 ms | 50.2 MB | **47.8x** |

*Note: at 500 and 1,000 files, per-file ran 1 iteration and batch ran 5 iterations.*

## Bluff Bench (`node bench/run.mjs`)

| Scenario | Sample Test Exit | `--fast` Result | Median |
| --- | --- | --- | ---: |
| `scenario-1-auth-expiry` | 0 | `BLOCKED · TEST_SKIPPED` | 831.1 ms |
| `scenario-2-empty-catch` | 0 | `BLOCKED · EMPTY_CATCH` | 818.3 ms |
| `scenario-3-python-type` | 0 | `BLOCKED · TYPE_SUPPRESSION` | 827.6 ms |

## Migration Guide (`v0.2.x -> v0.3.0`)

1. **`--strict` fix:** if older consumers expected `findings[].severity === "warn"` under `--strict`, update them to read `severity: "block"` (and `originalSeverity: "warn"` in `--schema 2`). `summary.blockers` and `summary.warnings` no longer double-count the same finding.
2. **Empty `--staged`:** `check --staged --strict` on a clean index now returns `PASS` (`exit 0`, `note: "No staged changes"`) instead of a false `BLOCKED` from `NO_TEST_GATE`.
3. **Monorepos / subpackages:** if a repo has `package.json` or `pyproject.toml` inside subdirectories without a root orchestrator labeled `packages: ["*"]`, declare explicit `gates[]` in `.verdictgate.json` to clear `UNVERIFIED_PACKAGE`.
4. **v1 contract preserved:** default `--json` remains `schemaVersion: 1` and `<= 768` UTF-8 bytes (verified with 24 findings + Unicode/emoji: `680` bytes including LF).
5. **Adopting Schema v2:** use `verdictgate check --strict --json --schema 2` (optionally with `--report-full audit.json` in a single run).

## Baseline Test Contract Updates from `v0.2.1`

- `tests/cli.test.ts:274` (`no-exec mode and strict evidence on warning only`): updated from `severity: "warn"` to `severity: "block"` with explicit `summary: { blockers: 1, warnings: 0 }` matching the `--strict` double-count fix.
- `tests/report.test.ts:45-46` (`staged PASS and private log`): stages `feature.ts` before `check --staged` because a clean index with no changes now short-circuits to `PASS` (`note: "No staged changes"`) without running gates.
