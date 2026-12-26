# VerdictGate 0.3.5

Hardening release built on `v0.3.4` (`5be4d98e538efae892e368affc168c915c7a01d2`). This release closes offline reliability and security hardening items, introduces fail-closed tri-state evidence verification, and defines an explicit, auditable coverage completeness contract in Schema v2 while keeping Schema v1 unchanged (`<= 768` UTF-8 bytes including trailing LF, zero new keys). Zero runtime dependencies, 100% local/offline execution, and pure LF line endings remain strictly preserved.

## Intentional Behavior Changes

- **Explicit coverage completeness (`coverage.completeness`, `coverage.scanner`, `summary.notComputed`).**
  - Schema v2 adds `summary.notComputed: ["preExistingWarnings"]` while keeping `summary.preExistingWarnings: 0` as a number for backward compatibility.
  - Schema v2 adds `coverage.completeness` (`rule: "required-categories-and-scope-v1"`, `requiredCategories`, `requiredSource`, `executedCategories`, `optionalNotEvaluated`, `incompleteReasons`) and `coverage.scanner` (`filesScanned`, `filesSkipped`, `parseConfidence`).
  - `coverage.evaluated` now includes `"scanner"` only when `filesScanned > 0` (omitted on empty diffs).
  - `coverage.complete` is now defined strictly as `incompleteReasons.length === 0`, using a closed enum: `required_gate_missing`, `package_unverified`, `files_skipped`, `submodules_detected`, `heuristic_parse`, `execution_skipped`, `evidence_unverifiable`. Optional categories that are not required appear in `optionalNotEvaluated` and do not force `complete: false`. Oversized/skipped files and `--fast`/`--no-exec` runs now report `complete: false` and set Schema v1 `incomplete: true` (while `skipped` in Schema v1 continues to count skipped tests).
- **Fail-closed evidence freshness & `EVIDENCE_UNVERIFIABLE` (rule #22).**
  - Schema v2 adds an `evidence` block: `{ status, method, reason, fingerprint, limits }` with `status` in `"verified" | "stale" | "unverifiable" | "not_applicable"` and `method` in `"worktree-fingerprint" | "base-fingerprint" | "staged-snapshot" | "static-only" | "none"`.
  - Git calls inside freshness fingerprinting now use explicit timeouts (30s), overflow/spawn/exit discrimination, and `GIT_CEILING_DIRECTORIES` containment so a corrupted `.git/HEAD` cannot cause Git to walk up into an unrelated parent repository.
  - Unborn repositories (no commits yet) are distinguished from Git failures via `git symbolic-ref -q HEAD`.
  - Filesystem `ENOENT` (deleted file) is distinguished from `EACCES`/`EBUSY` (recorded as `readFailures` and marked `"unverifiable"`).
  - `git status --porcelain=v1 -z` entries are parsed as structured tuples instead of splitting on `"->"`, keeping filenames containing `->` safe.
  - Files larger than 4 MiB are hashed via streaming SHA-256 chunks instead of relying on `size + mtimeMs`.
  - Cache directory exclusions (`coverage`, `.vitest`, `.tox`, etc.) apply only to untracked/ignored entries (`??`/`!!`), never to tracked files.
  - When freshness verification fails, `evidence.status` becomes `"unverifiable"`, legacy `evidenceFresh` becomes `false`, and the new `EVIDENCE_UNVERIFIABLE` rule is emitted (default severity `warn`; promotes to `block` under `--strict`). On `ERROR` reports, `evidence.status` is `"not_applicable"` and `evidenceFresh` is `false`.
- **Snapshot hardening for `--staged`.**
  - Temporary link tracking is now incremental: caller-owned `createdLinks` records every link immediately upon creation, and cleanup removes symlinks with `lstatSync` + `unlinkSync` and verifies no symlinks remain before recursive directory deletion.
  - `SIGINT` and `SIGTERM` handlers terminate active gate processes and run snapshot/link cleanup before exiting, with listeners cleanly detached in `finally`.
  - Linked `node_modules/` directories are fingerprinted (`.package-lock.json` hash plus top-level, scoped, and `.bin` entries) before and after `--staged` gate execution. Any mutation fails with `ERROR` (exit `2`, `INFRA`). Schema v2 records `"node_modules linked read-write"` in `evidence.limits`.
  - Relative tracked symlinks (`120000`) that resolve inside the repository root (such as `CLAUDE.md -> AGENTS.md`) are exported safely; absolute, cyclic, or escaping symlinks are rejected with `ERROR` (exit `2`) naming the symlink path.
- **Gate, manifest, CLI, and CI hardening.**
  - Narrowed snapshot missing-dependency `INFRA` detection to authentic loader errors (`ERR_MODULE_NOT_FOUND`, CJS `MODULE_NOT_FOUND` with loader context, Vite `Failed to resolve import ... from ...`). Failing test assertions that merely quote `"Cannot find module 'lodash'"` remain `BLOCKED` (exit `1`).
  - Manifest generation now stores gates in a null-prototype object so names like `constructor`, `toString`, `__proto__`, and `hasOwnProperty` never collide falsely.
  - Gate names are NFC-normalized, reject control/format characters (`\p{C}` including ZWSP and RLO), and enforce case-insensitive uniqueness.
  - `--report-full` now validates target existence (`EEXIST`) and parent directory validity before executing any gate.
  - `manifest update` error messages now name gates that produced no test IDs and suggest setting `reportFormat` or using `--test-reporter=tap`.
  - Default self-check timeout in `.verdictgate.json` increased to `300000` ms.
  - Added Node.js `24` and workflow `concurrency` cancellation to `.github/workflows/ci.yml`.
  - Added `*.py text eol=lf` to `.gitattributes` and normalized `bench/scenario-3-python-type/age.py` to LF.
  - Modularized internal CLI execution into `scanStage`, `gateStage`, `evidenceStage`, and `manifestStage`, and centralized `exitCodeOf` and `scopeOf`.

## Local Verification

- Verified `npm run typecheck`, `npm run build`, full `npm test` (Vitest + Bluff Bench 3/3), pure LF (`0` CR bytes) across packaged/docs/CI/Python fixture files, `npm pack --dry-run` (0 runtime dependencies), and a deterministic 2,500-case JSON v1 fuzz test guaranteeing valid JSON, `<= 768` UTF-8 bytes, and zero `U+FFFD`.
- Verified the three local self-checks (`check --strict`, `check --strict --json`, and `check --strict --json --schema 2`).

## Out of Scope

- Historical `preExistingWarnings` computation, Windows Job Object process-tree enforcement, and semantic/LLM verification remain out of scope for `0.3.5`.
