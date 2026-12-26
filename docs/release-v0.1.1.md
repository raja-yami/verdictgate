# VerdictGate v0.1.1 — Reliability Release

## Verification & Reporting

- The Schema v1 summary includes mode, finding counts, gate results, duration, and omitted entry count. JSON output is capped at 768 bytes. Terminal output shows fuller evidence.
- Zero-test detection distinguishes passes, failures, and skipped tests. Python formatter-only config files no longer trigger `pytest`.
- Infrastructure errors return `ERROR` along with prior gate results and details for the failing gate.

## Scanner Accuracy

- The scanner reads Git context to recognize renames, block comments, and docstrings. Indentation changes, ordinary variables, and config documentation edits are not treated as verification weakening.
- Centralized rules distinguish hardcoded mock literals from function calls. Emptied verification scripts, VerdictGate config changes, and edits to managed blocks are reported.
- The scanner records files skipped due to size or context limits. Use `--strict` to block warnings.

## Installation & Migration

- The installer validates all targets before writing, ignores markers inside fenced code blocks, and rolls back files on write failures. The CLI version is read from `package.json`.
- When upgrading from `0.1.0`, review and back up any customized skill, Cursor rule, or hook before replacing them. The installer refuses to overwrite modified custom files. Managed blocks inside `AGENTS.md` and `CLAUDE.md` can be updated via `init`.
- After publishing, run `npx verdictgate@0.1.1 init --all --hook` in a trusted repo, followed by `npx verdictgate@0.1.1 check --json`. For monorepos, configure verification scripts at the root.
