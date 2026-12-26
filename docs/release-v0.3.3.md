# VerdictGate 0.3.3

This patch release preserves 0 runtime dependencies, 100% local/offline execution, pure LF line endings across packaged files and templates, the JSON v1 cap (`<= 768` UTF-8 bytes including trailing LF), and full Schema v2 compatibility.

## Summary of Changes

- **F01 — Gate name uniqueness validation (`src/config.ts`, `src/gate/manifest.ts`).** Duplicate `gate.name.trim()` entries are rejected during config loading before `check` or `manifest update` runs, exiting `2` (`ERROR`), naming the duplicate and both conflicting `gates[]` indexes, and leaving any existing manifest untouched. `saveManifest` also rejects duplicates defensively before writing.
- **F02 — `--staged` snapshot dependency readiness & hook consistency (`src/git/snapshot-deps.ts`, `src/git/scope.ts`, `src/gate/runner.ts`, `templates/pre-commit.sh`).** Before exporting a `--staged` snapshot in a Node project, VerdictGate compares lockfile hashes (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock`, `bun.lockb`) and `package.json` dependency fields between the index and working tree. When they match, local `node_modules/` exists, and no linked workspace package has unstaged/untracked edits outside the index, `node_modules/` is linked temporarily (using a Windows `junction` without admin privileges) and unlinked before temp cleanup. When prerequisites fail (mismatched lockfile/deps, missing `node_modules/`, or absent runner/external package inside the snapshot), verification stops with `ERROR` (exit `2`) without running any automatic network install. Broken relative app imports (e.g. `./missing.mjs`) remain `BLOCKED` (exit `1`). `pre-commit.sh` checks `node_modules/.bin/verdictgate`, then `PATH`, then `npx --offline`.
- **F03 — Monorepo manifest scope policy (`src/types.ts`, `src/config.ts`, `src/gate/index.ts`, `src/gate/manifest.ts`).** `"global"` remains the backwards-compatible default. The new `manifest.scope: "selected"` option excludes configured baseline gates outside active `paths` filters without emitting `MISSING_BASELINE_TESTS`, recording the exclusion reason explicitly in `coverage.skipped` and `note`. Two real regressions remain caught in `"selected"` mode: baseline gates removed from `gates[]` and missing test IDs in active gates.
- **F06 — `README.md` example sync & `diffSha256` boundary.** The monorepo example in `README.md` now includes `web:typecheck` to match `requiredGates: ["typecheck", "test"]`, plus `manifest.scope`. `--report-full` docs clarify that identical `diffSha256` between stdout and report file is guaranteed for Schema v2 (compact Schema v1 omits `diffSha256` from stdout to keep the 768-byte budget). Guarded by automated extraction tests in `tests/v0.3.3-readme-and-consumer.test.ts`.
- **F08 — CLI modularization, contract tests, tarball consumer test & CI matrix.** Split CLI orchestration into `src/cli/plan.ts`, `src/cli/execute.ts`, and `src/cli/output.ts` with a thin `src/cli.ts` entrypoint after freezing JSON v1/v2 contracts in `tests/v0.3.3-contracts.test.ts`. Added an offline tarball consumer test (`.tgz`, 0 runtime deps, idempotent `init --all --hook`, `--staged`, and pre-commit hook) and updated `.github/workflows/ci.yml` (Ubuntu, Windows, macOS on Node 20, plus Ubuntu Node 22 and `npm pack --dry-run`).

## Out of Scope

- **F04 & F05** remain scheduled for `v0.4.0` (alongside optional AI/Nebius integration planning).
- **F07 (Windows Job Object / N5)** remains parked; grandchildren detached via double-fork on Windows are not guaranteed to stop on timeout.

## Local Verification

Run `npm run typecheck`, `npm run build`, `npm test`, `node bench/run.mjs`, `npm pack --dry-run`, and the three local self-checks (`node dist/cli.js check --strict`, `--strict --json`, and `--strict --json --schema 2`).
