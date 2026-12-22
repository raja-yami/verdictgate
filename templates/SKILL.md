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
Only report verified success on a full PASS. Disclose skipped checks and warnings.
Require schemaVersion 1, mode full and status PASS. Check summary, findings and gate results.
On ERROR report the infrastructure problem, resolve it and verify again. Never treat ERROR as success.
If omitted > 0, run npx verdictgate check for the full terminal report before deciding what to fix.
