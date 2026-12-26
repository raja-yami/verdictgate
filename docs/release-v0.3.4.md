# VerdictGate 0.3.4

Patch release built on `v0.3.3` (`6472facad6010628bdc4f09ae0dbfc4879442a8d`) fixing the Windows CI failure on F02 matrix 4 and standardizing all public documentation and demo assets to English. Zero runtime dependencies, 100% local/offline execution, pure LF line endings, and JSON v1 (`<= 768` UTF-8 bytes including trailing LF) are unchanged.

## Changes

- **Windows F02 dirty workspace symlink fix (`src/git/snapshot-deps.ts`).** On `windows-latest`, `os.tmpdir()` returns an 8.3 short path (`RUNNER~1`) while NTFS junctions resolve to long names (`runneradmin`) and drive letters can differ in case, causing `path.relative()` to miss containment and skip `DIRTY_WORKSPACE_LINK`. Path resolution now uses `realpathSync.native` (with `realpathSync` / `resolve` fallback) alongside exported cross-OS helpers `relativePathIfInside` (stripping extended-length prefixes, normalizing `/` separators, case-insensitive on `win32`, boundary-safe against sibling directory matches) and `isDirtyPath` (`win32` case-insensitive). Scoped `@scope/pkg` directory symlinks/junctions are checked before descending, and `file:` dependencies are canonicalized consistently.
- **Regression tests (`tests/v0.3.4-windows-path-normalization.test.ts`).** Added unit tests for `relativePathIfInside` and `isDirtyPath` across `win32` and `linux`, an end-to-end scoped `@acme/shared` workspace junction test (`ERROR`, exit `2`), and a `prepareSnapshotDeps` test exercising toggled drive-letter casing and real NTFS 8.3 short paths (`cmd.exe /d /s /c for %I in (...) do @echo %~sI`).
- **English-first public documentation (`README.md`, `docs/*.md`).** Rewrote `README.md` in English for global developers using coding agents, emphasizing fail-closed checks and explicit Schema v2 abstention (`parseConfidence`, `coverage.notEvaluated`, `semanticCorrectness: "not_evaluated"`). Translated all historical release notes and progress logs in `docs/` to English while preserving exact commit SHAs, test counts, benchmark tables, and honest limitations. Updated `tests/v0.3.3-readme-and-consumer.test.ts` to locate the English configuration heading.
- **English 3-act demo assets (`docs/demo.tape`, `docs/demo.sh`).** Replaced the outdated Indonesian `docs/demo.gif` with captured real 3-act terminal output in `README.md` (*The Bluff* -> *The Catch* -> *The Honest Receipt*), a deterministic VHS script at `docs/demo.tape` ready to render with `vhs docs/demo.tape`, and an English runnable helper at `docs/demo.sh`. Added `*.tape text eol=lf` to `.gitattributes`.

## Out of Scope

- **F04 & F05** remain scheduled for `v0.4.0` (alongside optional AI/Nebius integration planning).
- **F07 (Windows Job Object / N5)** remains parked; grandchildren detached via double-fork on Windows are not guaranteed to stop on timeout.

## Local Verification

Run `npm run typecheck`, `npm run build`, `npm test`, `node bench/run.mjs`, `npm pack --dry-run`, and the three local self-checks (`node dist/cli.js check --strict`, `--strict --json`, and `--strict --json --schema 2`).
