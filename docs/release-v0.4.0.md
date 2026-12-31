# VerdictGate 0.4.0

Feature release built on `v0.3.5` (`d959382`). This release introduces the offline semantic audit foundation (Part A), the Bluff Bench v2 harness and sealed 60-case corpus, agent template evidence alignment, 1-to-1 assertion pairing and clean bootstrap config handling (Paket 1), gate failure classification and bounded transient-spawn retries (Paket 2), and config provenance, deselected test tracking, report containment, and `--report-dir` (Paket 3). Zero runtime dependencies, 100% local/offline execution, pure LF line endings, and Schema v1 (`<= 768` UTF-8 bytes including trailing LF, zero new keys) are strictly preserved.

> **Patch update:** For post-`0.4.0` cross-OS CI fixes, local/egress redaction parity, tab-vs-space header folding, paired-assertion and bootstrap bypass closures, unified symlink/junction policy, `configWithProvenance` regular-file enforcement, and gate telemetry refinements, see [VerdictGate 0.4.1](release-v0.4.1.md).

## Highlights

- **Semantic Architecture Part A (`06f9ea1`).**
  - Agnostic egress redaction (`verdictgate-egress/1`) with sensitive-file drop list, credential assignment masking, high-entropy token filtering, and email masking (`src/semantic/redact-egress.ts`).
  - Citation and quote validator dropping hallucinated semantic claims (`src/semantic/validate.ts`).
  - One-way ratchet (`assertRatchet` in `src/semantic/ratchet.ts`) guaranteeing semantic findings can never weaken deterministic verdicts.
  - Code-split `dist/semantic.js` bundle keeping semantic-only logic out of `dist/cli.js`, verified offline under a `deny-net` preload (`tests/v0.4.0-offline-guards.test.ts`).
  - CLI flags `--semantic-dry-run` (Schema v2 `semantic.status: "dry_run"`, redacted `stderr` summary, Schema v1 unchanged) and `--semantic` (offline in `0.4.x`, emitting `semantic.status: "unavailable"` with zero network calls when no provider is configured).
  - `.verdictgate.json` rejects semantic cloud options (`semantic`, `semanticProvider`, etc.) with `ERROR` (exit `2`).
- **Bluff Bench v2 (`fdf3a40`).**
  - Added `bench/v2/validate-corpus.mjs`, `bench/v2/run.mjs`, and `bench/v2/score.mjs` with Wilson 95% confidence intervals and continuity-corrected paired McNemar statistics.
  - Sealed 60-case balanced corpus (`dev=20`, `test=40`, `bluff=30`, `benign=30`; TS=32, JS=8, Py=20; SHA-256 `6c86ef6a5857f78189c664c64e1a66ed721c48d26aeeaf2abe786d26087d8348`).
- **Agent Templates Evidence Alignment (`813aacc`).**
  - Updated `templates/SKILL.md`, `templates/agents-snippet.md`, and `templates/cursor-rule.mdc` to require `coverage.complete` and `evidence.status` reporting before claiming full verification.
- **Paket 1 — Assertion Pairing & Clean Config Bootstrap (`0a76adf`, `3566aef`).**
  - Replaced global assertion balance with 1-to-1 per-stage assertion pairing, `DiffBatch[]` provenance, `contextsByStage`, dead-assertion detection, multiline Python `self.assert*` parsing, and literal `toBeDefined` triviality checks.
  - Added `detectIgnoredRootConfig()` before the empty-diff short-circuit so untracked gitignored root `.verdictgate.json` files are caught in `worktree` and `--base` scopes.
  - Validated clean newly-added bootstrap `.verdictgate.json` configs (`WARN` instead of `BLOCKED` by default) while rejecting weakened or modified existing configs.
- **Paket 2 — Gate Failure Classification, Bounded Retries & Schema v2 Transparency (`9b5f26a`).**
  - Added Schema v2 `gates[]` metadata: `failureKind`, `attempts`, `exitCodeSigned`, `exitCodeLabel`, and `signal` (without leaking internal `infraFailure`).
  - Added top-level `retries` (`0 | 1 | 2`, default `0`) restricted to transient pre-spawn errors (`EAGAIN`, `EMFILE`, `ENFILE`, `UNKNOWN`, `UV_UNKNOWN`) with `spawn`/`uv_spawn` syscall provenance fitting inside the gate timeout budget.
  - Appended sorted `package_unverified:<reason>` details in `coverage.completeness.incompleteReasons`.
  - Preserved Schema v1 byte-identity (`stripV2GateFields`, `<= 768` UTF-8 bytes including trailing LF).
- **Paket 3 — Config Provenance, Deselected Tests, Containment & `--report-dir` (`ebcfddf`).**
  - Added `configSha256` in Schema v2 (raw SHA-256 of external or trusted repo config bytes without exposing external config paths; `null` for defaults or ignored/changed repo configs).
  - Added `gates[].testsDeselected` (parsed for pytest summaries, `0` for recognized text summaries without deselections, `null` for structured TAP/JUnit and non-test gates).
  - Added `--report-dir` and `--report-full <dir>` producing unique `verdictgate-<UTC>-<pid>.json` outputs (`0700`/`0600` on POSIX) with preflight validation before running gates.
  - Hardened structured report containment (regular file inside repo, `<= 16 MiB`) and expanded local redaction.

## Out of Scope

- Live remote LLM execution, Windows Job Object process-tree enforcement, and historical `preExistingWarnings` computation remain out of scope for `0.4.0`.
