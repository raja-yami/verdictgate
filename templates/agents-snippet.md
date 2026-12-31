<!-- verdictgate:start -->
Run `npx verdictgate check --json` before completion.
Use `check --staged --strict` for the index snapshot or `check --base main` on a clean PR checkout.
Inspect TRIVIAL_ASSERTION and ASSERTION_WEAKENED. Restore meaningful value checks.
Use --schema 2 --report-full with a fresh private path (or --schema 2 --report-dir) for complete findings, coverage, and evidence.status. PASS covers only evaluated checks. Semantic correctness needs review.
Keep tests and .verdictgate.json intact. Fix root causes for at most three rounds.
Report unresolved findings and exit codes honestly.
Read schemaVersion 1 from compact --json stdout, or pass --schema 2 when reading full-report fields such as evidence.status. On ERROR resolve the environment issue and rerun.
Claim full verification only when the full-mode run reports PASS, coverage is complete (`incomplete` is not true in the compact report and `coverage.complete === true` in the full report), and every check required by the prompt or configuration has a passing result and verified evidence from that same run.
If `incomplete: true`, Git scope is empty, or any required check did not run or lacks verified evidence, label the result **Verification incomplete**. This includes a missing required typecheck or lint result, or an unresolved count of deselected tests.
Report one row per required check with its command, scope, outcome or reason, and the applicable `evidence.status` from the Schema v2 full report (`--schema 2 --report-full` or `--json --schema 2`). Mark missing evidence as unavailable. Always pass `--schema 2` to inspect `evidence.status`, because Schema v1 full reports only include `evidenceFresh`, which alone is insufficient.
If `omitted > 0`, read the full report from the same run if available. If a rerun is needed, keep the original Git scope, configuration, and revision reference fixed. Record it as a new run and keep its results and evidence together.
<!-- verdictgate:end -->
