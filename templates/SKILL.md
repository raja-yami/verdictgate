---
name: antibluff
description: Verify coding changes before reporting completion.
---
Run `antibluff check --json` in the trusted project root before claiming completion.
Read each finding and gate exit code. Fix root causes and rerun the full check.
Never weaken tests, suppress errors, edit .antibluff.json or disable verification to obtain PASS.
Limit fixes to three iterations. If still blocked, report the remaining evidence and stop.
Only report verified success on a full PASS. Disclose skipped checks and warnings.
