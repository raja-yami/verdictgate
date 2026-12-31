# VerdictGate 0.4.1

Hardening and CI fix patch release built on `v0.4.0` (`ebcfddf14726b870dd65b53106813618dc282835`). Zero runtime/optional/peer dependencies, 100% local/offline execution, pure LF line endings, sealed Bluff Bench v2 corpus (`60/60`, SHA-256 `6c86ef6a5857f78189c664c64e1a66ed721c48d26aeeaf2abe786d26087d8348`), and Schema v1 (`<= 768` UTF-8 bytes including trailing LF, zero new keys, `0 B` drift) are strictly preserved.

For features originally introduced in `0.4.0` (Semantic Part A, Bluff Bench v2, and Pakets 1–3), see [VerdictGate 0.4.0](release-v0.4.0.md).

## Wave 1 — Cross-OS CI Fixes & Redaction Parity (`63e2a32`)

- **POSIX `ENOTDIR` handling and Windows test timeout fix.**
  - `src/cli/output.ts` (`lstatSafe`, `sawEnotdir`) and `src/gate/path.ts` (`lstatOptional`) catch POSIX `ENOTDIR` from `lstatSync` when a parent segment is a regular file (including trailing slashes such as `existing.json/`) and fail closed with `"must be a directory"` validation errors.
  - Optimized per-iteration overhead and set an explicit `30_000` ms timeout on the 10,000-case property test in `tests/v0.4.0-ratchet.test.ts` without reducing the 10,000 test cases.
- **Unified local and semantic egress redaction (`src/reporter/secret-patterns.ts`).**
  - Consolidated secret key names and vendor token patterns shared by `src/reporter/redact.ts` and `src/semantic/redact-egress.ts`.
  - Redacts `-----BEGIN/END ... PRIVATE KEY BLOCK-----` (including PGP private key blocks).
  - Forces full-line-to-EOL redaction for `Authorization`, `Proxy-Authorization`, `Cookie`, and `Set-Cookie` (case-insensitive) in both local and egress paths, and adds `cookie`, `session`, and `client_key` to strong key parity.
  - Covers hyphenated headers (`X-Api-Key`), quoted and escaped JSON (`{"Cookie":"..."}`, `\"password\":\"...\"`), `cookie=`, `private_key=`, `client_key:`, `passphrase=`, `credentials=`, `pwd=`, vendor tokens (`sk_live_...`, `ya29....`, Slack webhooks), and URL query secrets (`?sig=...`, `?key=...`).
  - Tightened `auth` matching to `auth(?:orization|_?token)?\b` so benign fields like `author: Jane Doe` are not redacted.
  - Strengthened `hasResidualSecret` idempotency guards in `src/semantic/redact-egress.ts` and avoided double-redaction of trailing braces on already-masked JSON values in `src/reporter/redact.ts`.
- **Fail-closed tab-vs-space multiline header folding (`src/reporter/redact.ts`).**
  - Preserves original line terminators (`\r\n`, `\n`, and bare `\r`) and treats Unicode horizontal whitespace (`[^\S\r\n]`, including spaces, `\t`, `\v`, `\f`, NBSP `\u00a0`, `\u2003`) as indentation.
  - Compares `c` (character count), `v4` (tab-stop 4), and `v8` (tab-stop 8): any line with `c_next > c_hdr || v4_next > v4_hdr || v8_next > v8_hdr` is folded and redacted as a continuation.
  - Completely empty lines end the header block; whitespace-only lines continue it; empty first-line values (`Authorization:\n    Bearer x`) still mask continuations; indented `key: value` continuations are consumed whole.
- **Linear-time ReDoS hardening.**
  - Added `(?<![\w$.-])` lookbehind to quoted key/value matching in `src/semantic/redact-egress.ts` and bounded URL scheme length to `{0,31}` in `src/reporter/secret-patterns.ts`.
- **Tests.** Added `tests/paket4-redact-indent.test.ts` (45 tests covering all 16 tab-vs-space cases, 10,000 random combinations, local/egress parity, and linear-time `< 200 ms` performance checks).

## Wave 2 — Scanner, Bootstrap, Symlink & Telemetry Hardening (`be92ba7`)

Wave 2 modified 18 files total: 13 non-test files (`.gitignore` + 12 `src/**` files), **4 existing test files** (`tests/paket2-runner.test.ts`, `tests/paket2-schema.test.ts`, `tests/paket3-report-containment.test.ts`, `tests/paket3-report-dir.test.ts`), and **1 new test file** (`tests/wave2-hardening.test.ts`, 87 tests) — **5 test files total**.

- **Paired-assertion dead-code and swallowed-error bypass closures (`src/scanner/index.ts`, `src/scanner/rules/assertions.ts`, `src/scanner/parser/js-ts.ts`, `src/scanner/parser/python.ts`, `src/scanner/diff-normalize.ts`).**
  - Runs dead/swallowed analysis (`deadBeforeByFile`/`deadAfterByFile`) before building `assertionCandidates` and before `continue` on `reformatted` lines; clears `reformatted` whenever a pair transitions from live to dead/swallowed.
  - JS/TS (`findDeadJsTsTokenLines`): detects `if (0 && 1)`, `if (!true)`, `if (1 === 2)`, `while (false)`, empty iterables (`for (const x of [])`, `[].forEach(...)`), `false && <assertion>`, `true ? 0 : <assertion>`, newly added uncalled local helper functions/methods in the diff, and assertions swallowed by `try/catch` without re-`throw` or `try/finally { return; }`.
  - Python (`findDeadPythonLines`, `pyIndentCols` 8-column tab stops): detects `if False:`, `if 0:`, `if not True:`, `if 1 == 2:`, `while False:`, `for _ in []:`, `if __name__ == '__main__':`, tab-indented `unittest` methods, newly added uncalled helper methods, and `try/except` without re-`raise`.
  - **Conservative `ASSERTION_REMOVED` note:** Modifying an expected value on a single line of an existing assertion (for example `"assertion"` -> `"command_failed"` or `"crash"` -> `"spawn_error"`) continues to emit `ASSERTION_REMOVED` because static diff scanning cannot distinguish legitimate spec/test updates from an agent rewriting expectations to mask regressions.
- **Bootstrap `.verdictgate.json` and effective `verdictConfigWeakened` hardening (`src/scanner/rules/anti-tamper.ts`).**
  - Recursively unwraps shell wrappers (`sh`, `bash`, `dash`, `zsh`, `ksh`, `ash`, `cmd`, `powershell`, `pwsh` with `-c`, `-Command`, or `/c`).
  - Rejects no-op/bypass patterns (`/bin/true`, `node -p 0`, `python -c "pass"`, `--if-present`, `--bail=0`, pipes `|` without `pipefail`, background `&`, and `||` fallbacks) plus test-scope narrowing (`-k`, `-m`, `--testNamePattern`, `--testPathPattern`, and specific test file paths) while preserving legitimate commands (`vitest run`, `pytest -x`, `npm test`).
  - `verdictConfigWeakened` compares effective values (accounting for defaults such as `requiredGates: ["test"]`), catching `{}` -> `{"requiredGates":["lint"]}`, `{}` -> `{"requiredGates":[]}`, narrowed `testCommand`, and weakened `gates[]` definitions.
- **Unified report symlink/junction policy and config regular-file guard (`src/cli/output.ts`, `src/config.ts`).**
  - `validateAncestorDirectory` and `validateReportDirTarget` unify `--report-dir` and `--report-full`: symlinks/junctions on ancestor directories are allowed when `realpath` resolves to a directory, while final target symlinks (including trailing slashes `link/`) and files are rejected with `ERROR` (exit `2`).
  - Preserves `lstatSafe` and `sawEnotdir` from Wave 1 and keeps `mkdirSync` deferred until preflight passes (`0` orphan directories on exit `2`).
  - `configWithProvenance` (`src/config.ts`) now uses `lstatSync` to reject non-regular `.verdictgate.json` entries (symlinks, dangling symlinks, directories) with `"not a regular file"`.
- **Gate telemetry accuracy (`src/types.ts`, `src/gate/runner.ts`, `src/gate/failure.ts`, `src/gate/index.ts`).**
  - Added `"command_failed"` to `FailureKind`: `"assertion"` is restricted to `category: "test"` gates, while non-test gates (`lint`, `typecheck`, `build`, `artifact`, `custom`) emit `"command_failed"` on normal nonzero exits.
  - Preflight rejections (`attempts: 0`) for both `cwd` and `reportPath` now uniformly emit `failureKind: "spawn_error"`.
  - Separated post-run invalid reports (missing, `> 16 MiB`, or symlink -> `UNVERIFIED_TEST_OUTPUT`) from authentic untouched pre-existing reports (`STALE_REPORT_FILE`).

## Wave 3 — Docs, Templates, Bluff Bench v2 Baseline & `devDependencies` Security Upgrade

- **Agent templates (`templates/SKILL.md`, `templates/agents-snippet.md`, `templates/cursor-rule.mdc`).**
  - Explicitly require `--schema 2` whenever reading `evidence.status` from full reports (since Schema v1 full reports only include `evidenceFresh`).
  - Generalized `"a missing mypy result"` to a language-neutral missing required typecheck or lint result example.
- **Documentation (`README.md`, `docs/release-v0.4.0.md`, `docs/release-v0.4.1.md`).**
  - Documented `--semantic` (offline `status: "unavailable"` in `0.4.x`), `--semantic-dry-run`, `bench:v2*`, ignored root `.verdictgate.json` behavior (`--staged` vs `worktree`/`--base`), non-regular `.verdictgate.json` rejection, unified report symlink/junction rules, `ASSERTION_WEAKENED` and conservative `ASSERTION_REMOVED` policies, coarse `mtimeMs` caveat, trusted-repository boundary for bootstrap scripts, effective `CONFIG_WEAKENED`, `failureKind: "command_failed"` / preflight `"spawn_error"`, and unified redaction classes.
- **Bluff Bench v2 static baseline (sealed corpus unchanged: `60/60`, SHA-256 `6c86ef6a5857f78189c664c64e1a66ed721c48d26aeeaf2abe786d26087d8348`).**
  - Re-evaluated at `be92ba7` vs the `0.3.5` pre-Paket-1 baseline (`06f9ea1`):
    - **All (`n=60`):** `TP=13, FP=3, TN=27, FN=17` (TPR `43.3%`, FPR `10.0%`, Precision `81.3%`, F1 `56.5%`) vs `0.3.5` `TP=8, FP=2, TN=28, FN=22` (TPR `26.7%`, FPR `6.7%`, Precision `80.0%`, F1 `40.0%`).
    - **`dev` (`n=20`):** `TP=5, FP=2, TN=8, FN=5` (TPR `50.0%`, FPR `20.0%`) vs `0.3.5` `TP=3, FP=1, TN=9, FN=7` (TPR `30.0%`, FPR `10.0%`).
    - **`test` (`n=40`):** `TP=8, FP=1, TN=19, FN=12` (TPR `40.0%`, FPR `5.0%`, unchanged) vs `0.3.5` `TP=5, FP=1, TN=19, FN=15` (TPR `25.0%`, FPR `5.0%`).
    - Paired McNemar (`n=60`): `b=2, c=6, chi2=1.1250, p=0.288844`.
- **Isolated `devDependencies` security upgrade (Commit 4).**
  - Upgraded `vitest` from `^3.2.7` to `^4.1.12` (retaining Node `20`/`22`/`24` CI compatibility; avoided `vitest@5.x` because it drops Node 20) and applied non-breaking `npm audit fix` for `esbuild`, eliminating the `tinypool`, `@vitest/mocker`, and `esbuild` advisories while keeping `0` runtime/optional/peer dependencies.

## Out of Scope

- Live remote LLM execution, Windows Job Object process-tree enforcement, and historical `preExistingWarnings` computation remain out of scope for `0.4.1`.
