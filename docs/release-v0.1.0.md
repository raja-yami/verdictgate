## VerdictGate v0.1.0

VerdictGate inspects staged, unstaged, and untracked changes against nine rules. The CLI runs local typecheck, lint, and test checks and reports `PASS`, `WARN`, or `BLOCKED` with finding locations and exit codes. Agent adapters and an optional pre-commit hook are included.

## Installation

Requires Git, Node.js 20+, and a trusted repository. Once the package is available on npm:

```sh
npx verdictgate init --all --hook
npx verdictgate check
npx verdictgate check --json
```

## Pre-Release Verification

On Linux with Node.js 24.24.0, 63 Vitest tests passed. All three Bluff Bench scenarios exited `0` under the sample tests and `BLOCKED` under VerdictGate. Median timings across ten CLI invocations per scenario were 68.9 ms (skipped test), 72.2 ms (swallowed API error), and 69.8 ms (suppressed type check). Timings vary by machine.

Temporary repository checks confirmed that running `init` twice produces identical files, an empty repo returns `PASS` (`0`), and `it.skip` returns `BLOCKED` (`1`).
