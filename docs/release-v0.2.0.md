# VerdictGate 0.2.0

Building on baseline `6e79de7`, this release adds PR audits via `--base`, commit-candidate verification via `--staged`, external config references, and local audit reports via `--report-full`. Use `--version` to match the CLI against reports. Standard JSON stays capped at 768 bytes; `--all-findings` lifts that cap.

Two rules join the original nine: `TRIVIAL_ASSERTION` blocks literal checks that always pass, and `ASSERTION_WEAKENED` warns when a value assertion is replaced by an existence or truthiness check (`--strict` blocks it).

## Measured Regressions

| Case | v0.1.1 | v0.2.0 |
| --- | --- | --- |
| A, G, H — control, rename, and argument order | `PASS` | `PASS`, no findings |
| B, C — assertion removal | `BLOCKED` | `BLOCKED` · `ASSERTION_REMOVED` |
| D — skip | `BLOCKED` | `BLOCKED` · `TEST_SKIPPED` |
| E — literal | `PASS` | `BLOCKED` · `TRIVIAL_ASSERTION` |
| F — shallow check | `PASS` | `WARN`, strict `BLOCKED` · `ASSERTION_WEAKENED` |
| I — broken index, clean working tree | `PASS` in default mode | `--staged` `BLOCKED`, then `PASS` after `git add` |

The Windows baseline passed 111/111. The release suite passed 167/167, and Bluff Bench caught `TEST_SKIPPED`, `EMPTY_CATCH`, and `TYPE_SUPPRESSION`. Report fixtures retained all nine of nine blockers. The package has zero runtime dependencies.

## Evidence Limits

`unittest` runners are detected locally alongside `pytest`, Jest, Vitest, Mocha, and `node --test`. Output lacking proof of passing tests is blocked, and `--strict` also rejects skips and expected failures. Text-based parsing can be fooled and inspects only the log tail; multiline expressions and cross-hunk moves may be missed.

`--base` requires a clean checkout so gates test `HEAD`. Index snapshots reject symlinks and do not install dependencies, build artifacts, or submodules. The new hook checks the index — make sure tools are available on `PATH` before installing it. `PASS` covers only the recorded checks; semantic correctness still requires review.
