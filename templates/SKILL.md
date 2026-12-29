---
name: verdictgate
description: Verify coding changes before reporting completion.
---
Run `npx verdictgate check --json` in the trusted project root before claiming completion.
Use `check --staged --strict` for the index snapshot or `check --base main` on a clean PR checkout.
Inspect TRIVIAL_ASSERTION and ASSERTION_WEAKENED. Restore meaningful value checks.
Use --report-full with a fresh private path for complete findings and coverage. PASS covers only evaluated checks. Semantic correctness needs review.
Read each finding and gate exit code. Fix root causes and rerun the full check.
Never weaken tests, suppress errors, edit .verdictgate.json or disable verification to obtain PASS.
Limit fixes to three iterations. If still blocked, report the remaining evidence and stop.
Disclose skipped checks and warnings.
Read schemaVersion 1. Check summary, findings and gate results.
On ERROR report the infrastructure problem, resolve it and verify again. Never treat ERROR as success.
Claim full verification only when the full-mode run reports PASS, coverage is complete (`incomplete` is not true in the compact report and `coverage.complete === true` in the full report), and every check required by the prompt or configuration has a passing result and verified evidence from that same run.
If `incomplete: true`, Git scope is empty, or any required check did not run or lacks verified evidence, label the result **Verification incomplete**. This includes a missing mypy result or an unresolved count of deselected tests.
Report one row per required check with its command, scope, outcome or reason, and the applicable `evidence.status` from the full report. Mark missing evidence as unavailable. Use `evidence.status` to assess evidence, since `evidenceFresh` alone is insufficient.
If `omitted > 0`, read the full report from the same run if available. If a rerun is needed, keep the original Git scope, configuration, and revision reference fixed. Record it as a new run and keep its results and evidence together.
