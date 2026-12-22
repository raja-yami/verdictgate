<!-- verdictgate:start -->
Run `npx verdictgate check --json` before completion. Require a full PASS.
Use `check --staged --strict` for the index snapshot or `check --base main` on a clean PR checkout.
Inspect TRIVIAL_ASSERTION and ASSERTION_WEAKENED. Restore meaningful value checks.
Use --report-full with a fresh private path for complete findings and coverage. PASS covers only evaluated checks. Semantic correctness needs review.
Keep tests and .verdictgate.json intact. Fix root causes for at most three rounds.
Report unresolved findings and exit codes honestly.
Read schemaVersion 1. On ERROR resolve the environment issue and rerun. If omitted > 0, run npx verdictgate check for full evidence.
<!-- verdictgate:end -->
