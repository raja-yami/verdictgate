# VerdictGate 0.2.1

Patch release built on `878b557`. The CLI remains local with zero added runtime dependencies. Project tests execute with the caller's permissions — use only in trusted repositories.

## Changes by Finding

IDs follow the combined patch specification. First-audit IDs are noted where they differ.

| ID | Change & Impact |
| --- | --- |
| VG-001 | Full `--base` checks require a clean checkout. Local config edits are also protected during static analysis. Reports record checkout state and execution source. |
| VG-002 | Expanded scanner checks for assertions, final test declarations, skips, empty exception handlers, and type suppressions. |
| VG-003 | `unittest` loader covers root, packaged, and nested directories without double-counting modules (first audit VG-002). |
| VG-004 | Metrics cover multiple suites per gate. Failures and zero tests still block even on exit `0` (first audit VG-003). |
| VG-005 | Explicit categories map `mypy` to `typecheck` and `ruff` to `lint` (first audit VG-004). |
| VG-006 | `NO_TEST_GATE` emits `WARN` (or `BLOCKED` under `--strict`), including projects with no code changes. |
| VG-007 | Scanner detects removed test scripts, neutralized exits, inline runners, loosened ESLint flags, and `tsconfig` excludes. |
| VG-008 | Mock patterns focus on identifier segments and object/array/function values. Corpus covers 24 normal controls (first audit VG-005). |
| VG-009 | Redacts tokens, sensitive option pairs, and home paths across terminal, JSON, and full reports. |
| VG-010 | Node test output that prints only file names with no real cases is flagged empty. |
| VG-011 | Compact JSON includes `scope` and short `head` when present while staying within 768 bytes including LF. |
| VG-012 | Summaries and critical messages are captured live while preserving head and tail of logs. |
| VG-013 | Installer rollback does not rewrite targets that failed to write and remained unchanged. |
| VG-014 | Conflicting static modes and duplicate flags return `ERROR`. |
| VG-015 | `.gitattributes` enforces LF on templates and executables. |

## Compatibility

Schema v1 remains supported. Consumers should tolerate extra properties, multiple `unittest` gates, and category-based coverage. Use `--report-full` for details omitted from compact output. The CLI rejects full commit-base audits on a dirty checkout. Static scans do not prove tests passed.

## Limits

Text-based detection is heuristic. Node test names matching file paths may be classified as empty. Custom loaders, non-standard outputs, and multiline edits need manual review. Automatic redaction cannot guarantee every secret is caught. TypeScript `: any` annotations are not blanket-banned. Per-file Git performance (first audit VG-006) and broader POSIX timeout tests (VG-016) remain follow-up items.
