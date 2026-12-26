# VerdictGate 0.3.2

This patch candidate preserves the JSON v1 format (`<= 768` UTF-8 bytes including LF), Schema v2, and local execution with zero runtime dependencies.

## Re-Audit Fixes

- **N1.** Changes to `test`, `check`, `lint`, and `typecheck` scripts are inspected for added commands that mask failures or filters that narrow the suite. Stderr redirection and ordinary success chains remain allowed.
- **N2.** `stdout` and `stderr` line boundaries are preserved across stream switches. TAP failures on `stderr` are still captured even when `stdout` lacks a trailing newline.
- **N3.** Diffs touching default or custom manifests block verification. Review baseline updates separately after running `manifest update`. Required manifests (`manifest.enforce` or `--check-manifest`) must exist, be readable, and parse cleanly.
- **N4.** The scanner compares assertion counts per test name on structural parses. Moving an assertion into a helper outside a test is still detected when Git keeps those lines as context.
- **N6.** Changes inside caches under `src`, `lib`, and `app` now affect evidence freshness. Ordinary package-level caches remain excluded.
- **N7.** `.gitattributes` locks LF line endings on sources and npm package text files.
- **N8.** TAP outputs whose top-level test points fall short of the plan are marked partial. The scanner also recognizes additional skip/fail variants, Biome suppressions, empty callback `catch` handlers, and Python exception handlers using ellipsis (`...`).

## Remaining Limits

N5 is deferred to `0.4.0`. Terminating a process on timeout does not yet guarantee that grandchildren detached via double-fork on Windows are stopped. Windows Job Object integration and Windows verification remain follow-up work.

The scanner does not treat TypeScript `: any` parameter annotations or negative comparisons such as `expect(x).not.toBe(999999)` as violations on their own, since both can be valid. Script inspection uses static patterns and does not parse full shell grammar. Review baseline updates and runner commands manually before accepting results.

For local verification, run `npm run build`, `npm run typecheck`, `npm test`, and `node dist/cli.js check --strict` from a clean checkout.
