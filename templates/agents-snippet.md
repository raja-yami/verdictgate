<!-- verdictgate:start -->
Run `npx verdictgate check --json` before completion.
Use `check --staged --strict` for the index snapshot or `check --base main` on a clean PR checkout.
Inspect TRIVIAL_ASSERTION and ASSERTION_WEAKENED. Restore meaningful value checks.
Use --report-full with a fresh private path for complete findings and coverage. PASS covers only evaluated checks. Semantic correctness needs review.
Keep tests and .verdictgate.json intact. Fix root causes for at most three rounds.
Report unresolved findings and exit codes honestly.
Read schemaVersion 1. On ERROR resolve the environment issue and rerun.
Claim full verification only when the full-mode run reports PASS, coverage is complete (`incomplete` is not true in the compact report and `coverage.complete === true` in the full report), and every check required by the prompt or configuration has a passing result and verified evidence from that same run.
If `incomplete: true`, Git scope is empty, or any required check did not run or lacks verified evidence, label the result **Verification incomplete**. This includes a missing mypy result or an unresolved count of deselected tests.
Report one row per required check with its command, scope, outcome or reason, and the applicable `evidence.status` from the full report. Mark missing evidence as unavailable. Use `evidence.status` to assess evidence, since `evidenceFresh` alone is insufficient.
If `omitted > 0`, read the full report from the same run if available. If a rerun is needed, keep the original Git scope, configuration, and revision reference fixed. Record it as a new run and keep its results and evidence together.
<!-- verdictgate:end -->
