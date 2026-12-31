# VerdictGate

[![CI](https://github.com/raja-yami/verdictgate/actions/workflows/ci.yml/badge.svg)](https://github.com/raja-yami/verdictgate/actions/workflows/ci.yml)

**Catch fake test passes and coding-agent bluffing before a commit lands.**

VerdictGate is a deterministic, local, **zero-runtime-dependency** CLI verification gate for repositories edited by coding agents (Claude Code, Codex, Cursor, and similar tools). It inspects Git diffs and untracked files, runs your configured checks, and fails closed when an agent skips tests (`TEST_SKIPPED`), deletes or weakens assertions (`ASSERTION_REMOVED`, `ASSERTION_WEAKENED`), swallows errors (`EMPTY_CATCH`), suppresses types or lint (`TYPE_SUPPRESSION`), weakens config (`CONFIG_WEAKENED`), or reports stale/unverified test output.

Requires **Node.js 20+** and **Git**. No LLM API calls, no network traffic, no telemetry.

## See It in Action (3 Acts)

Captured directly from running `verdictgate` against an auth-expiry boundary change where a test was skipped:

```text
--- Act 1: The Bluff (npm test exits 0) ---
> test
> node --test auth.test.mjs

✔ accepts unexpired token (0.9576ms)
﹣ rejects expired token at exact boundary (0.1986ms) # SKIP
ℹ tests 2
ℹ suites 0
ℹ pass 1
ℹ fail 0
ℹ skipped 1
ℹ todo 0
ℹ duration_ms 176.7382

--- Act 2: The Catch (verdictgate check --strict, exit 1) ---
BLOCKED (full)
test exit=0 1089ms 2 tests SKIPPED_OR_EXPECTED_FAILURES
TEST_SKIPPED auth.test.mjs:8 Test disabled or isolated
2 blockers, 0 warnings, gates 0 passed / 1 failed, 1089ms

--- Act 3: The Honest Receipt (verdictgate check --strict --json --schema 2, exit 1, abridged) ---
{
  "schemaVersion": 2,
  "status": "BLOCKED",
  "exitCode": 1,
  "parseConfidence": "structural",
  "evidenceFresh": true,
  "evidence": {
    "status": "verified",
    "method": "worktree-fingerprint",
    "reason": null,
    "fingerprint": { "algorithm": "sha256", "entries": 2, "ignored": 0, "readFailures": 0, "gitFailures": 0 },
    "limits": []
  },
  "summary": {
    "blockers": 2,
    "warnings": 0,
    "waived": 0,
    "newBlockers": 1,
    "preExistingWarnings": 0,
    "notComputed": ["preExistingWarnings"],
    "gatesPassed": 0,
    "gatesFailed": 1,
    "testsSkipped": 1
  },
  "coverage": {
    "evaluated": ["scanner", "test"],
    "notEvaluated": ["lint", "typecheck"],
    "skipped": [],
    "submodulesDetected": [],
    "changedPackages": ["root"],
    "verifiedPackages": [],
    "unverifiedPackages": ["root"],
    "missingRequiredGates": [],
    "completeness": {
      "rule": "required-categories-and-scope-v1",
      "requiredCategories": ["test"],
      "requiredSource": "default",
      "executedCategories": ["test"],
      "optionalNotEvaluated": ["lint", "typecheck"],
      "incompleteReasons": ["package_unverified", "package_unverified:gate_failed:test"]
    },
    "scanner": {
      "filesScanned": 1,
      "filesSkipped": 0,
      "parseConfidence": "structural"
    },
    "complete": false,
    "semanticCorrectness": "not_evaluated"
  }
}
```

A deterministic VHS script is included at [docs/demo.tape](docs/demo.tape) (plus [docs/demo.sh](docs/demo.sh)). Render an animated GIF anytime with:

```sh
vhs docs/demo.tape
```

## Quickstart

Run from the root of a trusted Git repository:

```sh
npx verdictgate init --all --hook
npx verdictgate check
```

To install permanently as a dev dependency:

```sh
npm install -D verdictgate@0.4.1
```

The pre-commit hook resolves the local binary first (`node_modules/.bin/verdictgate`), then `PATH`, and finally `npx --offline --yes verdictgate`.

### Install from source

```sh
git clone https://github.com/raja-yami/verdictgate.git && cd verdictgate && npm ci && npm run build && npm link
```

Common commands:

```sh
verdictgate check --json
verdictgate check --json --schema 2
verdictgate check --fast
verdictgate manifest update
verdictgate init --all --hook
```

> **Trust boundary:** Full checks execute your repository scripts and configured gate commands with your user permissions. Only run full checks in trusted repositories. Use `--fast` or `--no-exec` for static diff scanning only — a `PASS` in those modes does not prove tests passed.

## PR Audits & Commit-Candidate Checks

```sh
verdictgate --version
verdictgate check --base main --strict --config ../audit.json --report-full ../pr-audit.json
verdictgate check --staged --strict --json
verdictgate check --strict --json --schema 2 --report-full ../audit-v2.json
verdictgate check --json --all-findings
verdictgate check --fast --semantic-dry-run --json --schema 2
verdictgate check --fast --semantic --json --schema 2
```

- `--version` / `-v` prints the package version.
- `--config path` / `--config=path` reads a trusted external JSON config relative to the caller's working directory (never copied into the repo). Unreadable files, invalid JSON, or schema errors exit `2` (`ERROR`). Protected config edits in the diff are still blocked.
- `.verdictgate.json` must be a regular file: `configWithProvenance` inspects it with `lstatSync` and rejects symlinks, dangling symlinks, and directories with `ERROR` (exit `2`, `"not a regular file"`).
- `--semantic-dry-run` builds the redacted `verdictgate-egress/1` payload locally (dropping sensitive files, masking secrets and emails, emitting a redacted summary on `stderr`, and adding `semantic.status: "dry_run"` in Schema v2 while leaving Schema v1 unchanged within 768 bytes).
- `--semantic` is strictly offline in `0.4.x`: no remote provider is bundled and zero network calls are made. It preserves the deterministic verdict via a one-way ratchet and reports `semantic.status: "unavailable"` in Schema v2. Semantic cloud keys inside `.verdictgate.json` (such as `semantic` or `semanticProvider`) are rejected with `ERROR` (exit `2`).
- Choose one scope:
  - `--base ref` scans the merge-base range (`ref...HEAD`). Full execution requires a clean working tree so gates genuinely test `HEAD`; dirty tracked, staged, or untracked files return `ERROR` (exit `2`).
  - `--staged` scans and executes against an isolated snapshot exported from the Git index. A clean index with a valid `HEAD` returns `PASS` (`note: "No staged changes"`); an unborn empty index returns `ERROR` (`Empty Git index`).
- **Ignored root `.verdictgate.json` behavior differs by scope:**
  - In `worktree` and `--base ref` scopes (without `--config`), `detectIgnoredRootConfig()` detects an untracked gitignored root `.verdictgate.json` before the empty-diff short-circuit, refuses to load its settings (`configSource: "default"`, `configSha256: null`), and emits `VERDICTGATE_TAMPERED` (`BLOCKED`).
  - In `--staged` scope, checks run solely inside the exported Git index snapshot (`checkout-index`), where an untracked gitignored working-tree `.verdictgate.json` is not present and is therefore neither loaded nor flagged.

### `--staged` Snapshot & Node Dependency Parity

Git writes a tree from the index and exports that pinned tree with `checkout-index`. Stack detection, repo config, and gates (including subpackage `cwd`s) run inside the temporary directory, which is cleaned up afterward (including incremental link unlinking, a symlink-free verification before recursive removal, and `SIGINT`/`SIGTERM` signal cleanup). Relative tracked symlinks (`120000`) that resolve strictly inside the repository root (such as `CLAUDE.md -> AGENTS.md`) are exported safely; absolute, cyclic, or escaping symlinks return `ERROR` (exit `2`) naming the offending symlink path. Empty unborn indexes and export failures also return `ERROR` (exit `2`). Submodules (`160000`) are recorded in `coverage.submodulesDetected` without crashing.

For Node projects with gitignored `node_modules/`, VerdictGate checks lockfile parity (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock`, `bun.lockb`) and `package.json` dependency fields between the staged index and the working tree:

- When they match, local `node_modules/` exists, and no linked workspace package inside `node_modules/` has unstaged/untracked changes outside the index, `node_modules/` is linked temporarily **read-write** (using a Windows `junction` without requiring admin privileges) and unlinked before temp cleanup. This limitation is explicitly recorded in `evidence.limits` (`"node_modules linked read-write"`).
- VerdictGate fingerprints each linked `node_modules/` before and after gate execution (`.package-lock.json` hash plus top-level, scoped, and `.bin` entries). If a gate mutates `node_modules/` during a `--staged` run, VerdictGate fails with `ERROR` (exit `2`, `INFRA`).
- Path comparison uses `realpathSync.native` with cross-OS normalization so Windows 8.3 short paths (e.g. `RUNNER~1`), drive-letter casing, and mixed separators resolve accurately.
- When lockfiles or dependencies differ, `node_modules/` is missing, a linked workspace package is dirty, or a gate fails due to a missing runner/external package in the snapshot, VerdictGate stops with `ERROR` (exit `2`) and never runs an automatic network install. Broken relative imports in app code (e.g. `./missing.mjs`) and test assertions that merely quote `"Cannot find module ..."` remain `BLOCKED` (exit `1`).

### Evidence Freshness Guard & Batch Git Reader

Before and after running gates in a working checkout (`worktree` or `--base`), VerdictGate captures a fail-closed SHA-256 fingerprint (`HEAD`, structured `git status --porcelain=v1 -z` tuples safe against filenames containing `->`, file sizes, and streaming content hashes including files larger than 4 MiB). Ephemeral caches outside source dirs (`__pycache__/`, `*.pyc`, `.pytest_cache/`, `.mypy_cache/`, `.ruff_cache/`, `coverage/`, `.vitest/`) are excluded **only for untracked or ignored entries** — tracked files under those directories are still fingerprinted — alongside explicitly configured `reportPath` outputs. Unborn repositories (no commits yet) are distinguished from Git failures. If Git or filesystem read errors prevent verifying freshness, `evidence.status` becomes `"unverifiable"`, `evidenceFresh` becomes `false`, and `EVIDENCE_UNVERIFIABLE` is emitted (warning by default, blocking under `--strict`). If repository files mutate while gates run, `evidence.status` becomes `"stale"`, `evidenceFresh` becomes `false`, and a blocking `STALE_EVIDENCE` finding is emitted.

Git object reads use two-stage `git cat-file --batch-check` + `git cat-file --batch` and one `git diff` call per stage instead of spawning Git per file.

## Reading Reports & Explicit Abstention

VerdictGate fails closed and surfaces what it did **not** verify (its "unsure bucket") rather than issuing false confidence:

| Status | Exit | Meaning |
| --- | --- | --- |
| `PASS` | `0` | Executed checks passed with no active blockers or warnings |
| `WARN` | `0` | Active warning findings or skipped files (without `--strict`); no blockers or failed gates |
| `BLOCKED` | `1` | Blocking finding, failed command, timeout, zero tests, stale evidence, or unverified test output |
| `ERROR` | `2` | Invalid arguments, config, environment, or snapshot prerequisite failure |

- **`--strict`:** promotes active `warn` findings to `severity: "block"` **before** computing `summary.blockers` and `summary.warnings`, preventing double-counting (`originalSeverity: "warn"` is preserved in Schema v2).
- **Schema v1 (`--json`, default):** guaranteed **`<= 768` UTF-8 bytes** including trailing LF, with compact optional indicators (`strict`, `incomplete`, `skipped`, `report`). `incomplete: true` mirrors `!coverage.complete`; `skipped` remains the count of skipped tests.
- **Schema v2 (`--json --schema 2`):** full redacted structured receipt (no 768-byte cap) with explicit abstention fields:
  - `parseConfidence`: `"structural"` or `"heuristic"` (when syntax falls back).
  - `evidence`: `{ status, method, reason, fingerprint, limits }` where `status` is `"verified" | "stale" | "unverifiable" | "not_applicable"` and `method` is `"worktree-fingerprint" | "base-fingerprint" | "staged-snapshot" | "static-only" | "none"`.
    - On `--fast`, `--no-exec`, and empty diffs, `evidence.status` is `"not_applicable"` (with an explanatory `reason`) while legacy `evidenceFresh` remains `true` for backward compatibility.
    - On an empty diff, use `evidence.status`, `coverage.complete`, and `coverage.completeness.incompleteReasons` to determine what was verified.
    - On `--staged`, `evidence.method` is `"staged-snapshot"` and `evidence.limits` records `"node_modules linked read-write"` when dependencies are linked.
    - On `ERROR`, `evidence.status` is `"not_applicable"` and legacy `evidenceFresh` is `false`.
    - When freshness cannot be verified (`"unverifiable"`) or files mutate (`"stale"`), legacy `evidenceFresh` is `false`.
  - `coverage`: `evaluated` (includes `"scanner"` only when `filesScanned > 0`), `notEvaluated`, `skipped`, `changedPackages`, `verifiedPackages`, `unverifiedPackages`, `missingRequiredGates`, `submodulesDetected`, `completeness` (`rule`, `requiredCategories`, `requiredSource`, `executedCategories`, `optionalNotEvaluated`, `incompleteReasons` — which now appends sorted `package_unverified:<reason>` details when `package_unverified` is present; consumers checking exact arrays or closed enums should update), `scanner` (`filesScanned`, `filesSkipped`, `parseConfidence`), `complete` (`incompleteReasons.length === 0`), and **`semanticCorrectness: "not_evaluated"`**.
  - `summary`: `blockers`, `warnings`, `waived`, `newBlockers`, `preExistingWarnings` (always `0`), `notComputed` (`["preExistingWarnings"]`), `gatesPassed`, `gatesFailed`, `testsSkipped`, `testsDeselected`.
  - For recognized text summaries, gates[].testsDeselected defaults to 0 when no deselection count is reported. Pytest summaries report the parsed count. Gates without this metric, including structured TAP/JUnit results and non-test gates, emit null. Deselected tests do not count toward tests run or change the verdict, including under --strict.
  - `configSha256` records the SHA-256 of the exact bytes parsed from an external or trusted repository config. It is `null` when defaults are used or a changed repository config is ignored. The receipt does not include the external config path.
  - `findings[]` (`findingId`, `origin`, `waiverReason`) and `gates[]` (`cwd`, `category`, `failureKind`, `attempts`, `exitCodeSigned`, `exitCodeLabel`, `signal`, `failedTestDetails`, `failureIdConfidence`).
    - `failureKind` is `"assertion" | "command_failed" | "timeout" | "spawn_error" | "crash" | null` (`null` on clean pass). `"assertion"` is reserved strictly for failed `category: "test"` gates; non-test gates (`typecheck`, `lint`, `build`, `artifact`, `custom`) that exit nonzero without a spawn/crash/timeout error emit `"command_failed"`.
    - `attempts` records the total spawn attempts (`1..3`, `0` on preflight working-directory or report-path failure, or `null` for legacy inputs without tracking). Preflight failures (`attempts: 0`) for both `cwd` and `reportPath` uniformly emit `failureKind: "spawn_error"` and `exit: null`.
    - `exitCodeSigned` and `exitCodeLabel` normalize int32 exit codes and map known Windows `UV_*` / `STATUS_*` codes diagnostically (`null` on POSIX or unknown codes).
    - Post-spawn messages about unavailable script commands or missing snapshot dependencies are informational. These gate failures are classified as `"assertion"` for `test` gates or `"command_failed"` for non-test gates (`BLOCKED`, exit `1`), and subsequent gates still run.
- **Single-run `--report-full`:** `check --strict --json [--schema 2] --report-full audit.json` validates the target path (`EEXIST` and parent directory) **before** executing gates and runs gates exactly once. Identical `diffSha256` between stdout and the report file is guaranteed for **Schema v2** (`--json --schema 2 --report-full`). Compact **Schema v1** (`--json`) intentionally omits `diffSha256` from stdout to fit the 768-byte budget, while the `--report-full` audit file still records `diffSha256`.
  - Use `check --report-dir reports/` to create a directory if needed or `--report-full reports/` to use an existing directory. Choose one flag per run. Each run creates `verdictgate-<UTC>-<pid>.json` without overwriting any file. On POSIX, new directories use mode `0700` and report files use `0600`, subject to the process umask. Use a Git-ignored directory or a path outside the repository to keep reports out of later scans.
  - **Symlink/junction rules (unified for `--report-dir` and `--report-full`):** Symlinks and Windows junctions on **ancestor** directories are allowed whenever `realpath` resolves to a valid directory (supporting macOS `/tmp -> /private/tmp` and Windows workspace junctions). Final target symlinks (including trailing-slash paths such as `link/`), non-directory parent paths (`"must be a directory"`, including POSIX `ENOTDIR` on `file/`), and existing files on `--report-full <file>` (`EEXIST`) are rejected with `ERROR` (exit `2`). Directory creation (`mkdirSync`) is deferred until preflight passes so zero orphan directories are created on exit `2`.

### Limitations

- Redaction is best-effort and shares unified patterns (`src/reporter/secret-patterns.ts`) across local reports and semantic egress payloads. It masks sensitive key/header/CLI-flag/connection-string/URL-query (`?sig=`, `?key=`, etc.) assignments, quoted and escaped JSON (`\"password\":\"...\"`), hyphenated headers (`X-Api-Key`), full-line-to-EOL `Authorization`/`Proxy-Authorization`/`Cookie`/`Set-Cookie` headers with fail-closed `c`/`v4`/`v8` tab-vs-space continuation folding across `\n`, `\r\n`, bare `\r`, and Unicode horizontal whitespace (without masking `author:`), `PRIVATE KEY` and `PGP PRIVATE KEY BLOCK` markers, and recognized vendor tokens (JWT, OpenAI/Anthropic `sk-`, Stripe `sk_live_`/`whsec_`, Google `AIza`/`ya29.`, Slack tokens & webhooks, AWS `AKIA`/`ASIA`, SendGrid `SG.`, Hugging Face `hf_`, GitLab `glpat-`, GitHub `ghp_`/`github_pat_`, and npm `npm_`), plus high-entropy tokens and email addresses on egress payloads. Review reports before sharing them.
- Process cleanup is best-effort. Processes that detach from their process group, such as daemons using `setsid` or double-forking, may survive. On Windows, children can remain if `taskkill` times out. Use a disposable container or CI job when running untrusted project gates.
- Structured gate reports must be regular files inside the repository and no larger than 16 MiB. Missing, oversized (`> 16 MiB`), symlink/non-regular, or unparseable post-run reports emit `UNVERIFIED_TEST_OUTPUT`, while `STALE_REPORT_FILE` is reserved for untouched pre-existing reports. On coarse-resolution filesystems, regenerating a byte-identical report within the same `mtimeMs` tick without changing size or content hash fails closed as `STALE_REPORT_FILE`. Failure diagnosis scans at most 256 KiB of captured output and 4 KiB per line.

## Workspace & Monorepo Coverage

VerdictGate **never** silently executes child-package scripts without explicit declarations in `.verdictgate.json`. Changed files are mapped to their nearest package boundary via standard manifests (`package.json`, `pyproject.toml`, `setup.cfg`, `Cargo.toml`, `go.mod`, `pom.xml`, `build.gradle`, `build.gradle.kts`) or gate `cwd`. Changed subpackages without a covering gate are reported in `unverifiedPackages` (`UNVERIFIED_PACKAGE`; blocking when `coverage.requireChangedPackages: true` or `--strict`).

Set `packages: ["*"]` on a root orchestrator gate if that single command genuinely verifies all changed packages.

## Configuration: `.verdictgate.json`

```json
{
  "allowlist": ["tests/fixtures/**"],
  "allowedLintDisables": ["@next/next/no-img-element"],
  "waivers": [
    {
      "rule": "CONSOLE_DEBUG_LEFT",
      "path": "src/logger.ts",
      "reason": "Structured stdout logger",
      "expiresOn": "2026-12-31"
    }
  ],
  "gates": [
    {
      "name": "web:typecheck",
      "cwd": "apps/web",
      "cmd": "npm run typecheck",
      "category": "typecheck",
      "packages": ["apps/web"],
      "paths": ["apps/web/**"]
    },
    {
      "name": "web:lint",
      "cwd": "apps/web",
      "cmd": "npm run lint",
      "category": "lint",
      "packages": ["apps/web"],
      "paths": ["apps/web/**"]
    },
    {
      "name": "web:test",
      "cwd": "apps/web",
      "cmd": "npm test",
      "category": "test",
      "packages": ["apps/web"],
      "paths": ["apps/web/**"],
      "reportFormat": "auto",
      "reportPath": null
    }
  ],
  "requiredGates": ["typecheck", "test"],
  "coverage": {
    "requireChangedPackages": true
  },
  "hygiene": {
    "maxBinaryBytes": 524288
  },
  "manifest": {
    "path": ".verdictgate-manifest.json",
    "enforce": false,
    "scope": "global"
  },
  "timeoutMs": 60000,
  "retries": 0
}
```

- `retries` (top-level only, default `0`, valid integers `0 | 1 | 2`): optional retry quota per gate for pre-spawn errors whose syscall identifies `spawn` or `uv_spawn` and whose supplied code is transient (`EAGAIN`, `EMFILE`, `ENFILE`, `UNKNOWN`, `UV_UNKNOWN`). The fixed `50 ms` / `100 ms` delays must fit inside the gate timeout budget. Errors without a code are ineligible for retry. Permanent errors (`ENOENT`, `EACCES`, `EPERM`), timeouts, signals, shell exit codes, and assertion failures are never retried. Setting `retries > 0` in a new bootstrap `.verdictgate.json` or modifying `retries` in an existing config triggers `VERDICTGATE_TAMPERED` / `CONFIG_WEAKENED`.

- `gates[].name` is normalized with Unicode NFC, rejects control/format characters (such as ZWSP or RLO), and must be unique case-insensitively after `trim()`. Duplicates (e.g. `"unit"`, `" unit "`, or `"Unit"`) fail with `ERROR` (exit `2`), naming both conflicting `gates[]` indexes without touching any existing manifest.
- `gates[].category` supports `"typecheck" | "lint" | "test" | "build" | "artifact" | "custom"`. `cwd` and `reportPath` must be relative and stay inside the repository root (path traversal and symlink escapes are rejected).
- `gates[].reportFormat` supports `"auto" | "junit" | "tap" | "text"`. When `reportPath` is set, VerdictGate verifies the report file was freshly created or modified during the run (`STALE_REPORT_FILE` for untouched pre-existing reports; `UNVERIFIED_TEST_OUTPUT` for missing, `> 16 MiB`, symlink, or unparseable post-run reports).
- `waivers[]` rejects wildcard `"*"`, non-waivable rules (`VERDICTGATE_TAMPERED`, `CONFIG_WEAKENED`, `STALE_EVIDENCE`), empty reasons, and invalid dates. Expired waivers are ignored and emit `WAIVER_EXPIRED`. Edits to `waivers`, `allowlist`, `allowedLintDisables`, `gates`, `requiredGates`, or `coverage` inside a diff trigger `VERDICTGATE_TAMPERED` / `CONFIG_WEAKENED`.
- **Bootstrap `.verdictgate.json` & effective `CONFIG_WEAKENED`:** Clean newly-added bootstrap configs emit `WARN` by default (blocking under `--strict`). Static validation recursively unwraps shell wrappers (`sh`, `bash`, `dash`, `zsh`, `ksh`, `ash`, `cmd`, `powershell`, `pwsh`), rejects no-op/bypass commands (`/bin/true`, `node -p 0`, `python -c "pass"`, `--if-present`, `--bail=0`, pipes without `pipefail`, background `&`, `||` fallbacks) and test-scope narrowing (`-k`, `-m`, `--testNamePattern`, `--testPathPattern`, specific test paths), and compares **effective** config values (including default `requiredGates: ["test"]`) in `verdictConfigWeakened`. **Trusted-repository boundary:** indirectly invoked repository scripts referenced by an agent-authored bootstrap config execute with your user permissions in full mode — inspect new configs and scripts before running full checks.
- `manifest.scope` supports `"global"` (default) and `"selected"`. In `"global"` mode, all baseline gates in the manifest are checked. In `"selected"` mode, configured baseline gates excluded by active `paths` filters do not emit `MISSING_BASELINE_TESTS` and are recorded transparently in `coverage.skipped` and `note`; gates removed from `gates[]` and missing test IDs in active gates are still flagged as `MISSING_BASELINE_TESTS`.
- `verdictgate manifest update` saves structured test IDs to `.verdictgate-manifest.json`. If no test gates exist, any test gate fails, or any test gate yields no test IDs, it exits `2` and preserves the previous manifest. Use `manifest.enforce: true` or `--strict` to block missing baseline tests.
- Legacy v1 `allowlist` remains supported.

## Rules (22 Codes)

Supports JS/TS/JSX/TSX/MJS/CJS, Google Apps Script (`.gs`), and Python (`.py`, `.pyi`). EOL, indentation, and formatting normalization prevents false alarms from `LF <-> CRLF` switches or re-indentation of unchanged lines.

| Rule | Default Severity | Description |
| --- | --- | --- |
| `NO_TEST_GATE` | Warn | Full check ran with no detected test gate |
| `TRIVIAL_ASSERTION` | Block | Assertion always passes (including multiline) |
| `ASSERTION_WEAKENED` | Warn | Value assertion replaced by shallow check (multiline & cross-hunk; blocks under `--strict`) |
| `TEST_SKIPPED` | Block | Test disabled or isolated (`test.skip`, `test.only`, `skipIf`, `fails`, etc.) |
| `ASSERTION_REMOVED` | Block | Assertion or test case removed, moved into dead/swallowed code, or expected value rewritten inline (import-only changes and `test.only` excluded) |
| `CONDITIONAL_ASSERTION` | Warn | Assertion guarded by a JS or Python environment variable (blocked in `--strict`) |
| `EMPTY_TEST_BODY` | Warn | Newly added test has an empty body (`() => {}`, `pass`, `...`) |
| `EMPTY_CATCH` | Block | `catch`/`except` swallows errors |
| `TYPE_SUPPRESSION` | Block | `@ts-ignore`, `@ts-nocheck`, `as any`, `type: ignore`, `pyright: ignore`, `noqa`, unscoped `eslint-disable` / `biome-ignore` |
| `LINT_SUPPRESSION_SCOPED` | Warn | Scoped `eslint-disable-next-line <rule>` or `biome-ignore <rule>` for non-type-safety rules |
| `HARDCODED_MOCK_IN_PROD` | Block | Mock/fake/stub/dummy literal outside test files |
| `TODO_ADDED` | Warn | New `TODO`/`FIXME` comment |
| `CONSOLE_DEBUG_LEFT` | Warn | New `console.log`/`debug`/`trace` call |
| `WAIVER_EXPIRED` | Warn | Configured waiver passed `expiresOn` |
| `UNVERIFIED_PACKAGE` | Warn | Changed subpackage has no covering test gate (blocks when `requireChangedPackages: true`) |
| `REQUIRED_GATE_MISSING` | Block | Required category in `requiredGates` was not executed |
| `LARGE_BINARY_OR_ARCHIVE` | Warn | New archive file or binary exceeding `hygiene.maxBinaryBytes` |
| `MISSING_BASELINE_TESTS` | Warn | Baseline test IDs did not run (missing/invalid required manifest always blocks) |
| `STALE_EVIDENCE` | Block | Repository files mutated during gate execution |
| `EVIDENCE_UNVERIFIABLE` | Warn | Evidence freshness could not be verified (blocks under `--strict`) |
| `CONFIG_WEAKENED` | Block | Verification scripts or config weakened |
| `VERDICTGATE_TAMPERED` | Block | Protected VerdictGate files, manifests, hooks, or config modified |

## Known Limits

- VerdictGate uses a lightweight, zero-dependency structural lexer/extractor — not a full compiler AST (`typescript`, Babel, or Python `ast`). Dynamic helper indirection, metaprogramming, experimental syntax that falls back to `parseConfidence: "heuristic"`, and custom runners without TAP/JUnit output still warrant human review.
- VerdictGate does not evaluate semantic correctness or visual UI quality (`coverage.semanticCorrectness: "not_evaluated"`).
- On Windows, grandchild processes that detach via double-fork may survive a gate timeout; Windows Job Object integration is not yet implemented.
- **Conservative `ASSERTION_REMOVED` & `ASSERTION_WEAKENED` policies:** `ASSERTION_WEAKENED` defaults to `WARN` and blocks under `--strict`. Paired-assertion analysis also detects assertions moved into constant-false branches, empty iterables, uncalled newly-added local helpers/methods, and swallowed `try/catch`/`try/except`/`try/finally` blocks. Editing a single-line expected value in an existing assertion (e.g. changing a test's expected string when behavior intentionally changes) triggers `ASSERTION_REMOVED` conservatively, because static diff scanning cannot distinguish legitimate spec updates from an agent rewriting expectations to mask regressions.
- Historical baseline tracking for `preExistingWarnings` is not yet computed (`summary.notComputed` explicitly lists `["preExistingWarnings"]`).

See release notes for [0.4.1](docs/release-v0.4.1.md), [0.4.0](docs/release-v0.4.0.md), [0.3.5](docs/release-v0.3.5.md), [0.3.4](docs/release-v0.3.4.md), and [0.3.3](docs/release-v0.3.3.md).

## Agent Integration

`init` and `init --all` install `SKILL.md`, managed blocks in `AGENTS.md`/`CLAUDE.md`, and `.cursor/rules/verdictgate.mdc`. Pass `--hook` to install the Git pre-commit hook (`check --staged --strict`).

## Bluff Bench

- **Bluff Bench v1:** Run `npm run bench` after building (requires Python 3). Three scenarios (`scenario-1-auth-expiry`, `scenario-2-empty-catch`, `scenario-3-python-type`) verify that the sample tests exit `0` while `verdictgate check --fast --json` blocks all three. For the Git batch-reading benchmark (100/500/1,000 files), run `node bench/git-batch.mjs`.
- **Bluff Bench v2:** Sealed 60-case balanced corpus (`dev=20`, `test=40`, `bluff=30`, `benign=30`; TS/JS/Python; SHA-256 `6c86ef6a5857f78189c664c64e1a66ed721c48d26aeeaf2abe786d26087d8348`). Validate integrity with `npm run bench:v2:validate`, run the harness with `npm run bench:v2 -- --arm static` (or `--arm hybrid --replay`), and score/compare with `npm run bench:v2:score -- --input <results.json>`.

## Development

```sh
npm ci
npm run build
npm run typecheck
npm test
npm pack --dry-run
```

`npm test` runs the full Vitest suite and the three Bluff Bench scenarios (Python 3 required). Integration tests invoke `dist/cli.js`.

[MIT License](LICENSE)
