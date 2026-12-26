# DeepSeek runtime usage-feedback acceptance

- Date: 2026-12-25 (UTC)
- Tested commit: `7dba25caf4c85b1cf0772dd56541395b40579456`
- Test command: `npm.cmd run experience:learning:deepseek:safe-storage`
- Filter: `STARTNIGHT_DEEPSEEK_TEST_NAME_PATTERN=learns from one settled workflow`
- Result: **1 passed / 0 failed**, process exit code 0.
- Test duration: 69,944 ms; total process duration: 72,699.6 ms.
- Model: `deepseek-flash` (as configured by the test environment).

## Acceptance evidence

The single live integration case completed the Learning → independent workflow reproduction → Verified promotion → reviewed adaptation → direct WorkPlan reuse → runtime feedback reconciliation path.

- Learned Experience: `a322489f-2f39-4605-a09c-5ddb360b0a86`
- Promotion: first two independent successful workflows remained Candidate; the second reproduction round reached three independent workflows and promoted the Experience to `verified`.
- Claim structure: one Strategy Claim; two linked steps, both complete; two distinct executed evidence items.
- Reviewed adaptation: `experience_plan`, `model_reviewed_adaptation`, execution succeeded, task-specific verification passed; one model call.
- Direct reuse: `experience_plan`, two tool calls, zero model calls; the new task artifact was read and its validation markers and values were returned.
- Runtime usage was persisted and visible in the subsequent real DeepSeek comparison prompt for the same Experience.
- Comparison prompt contained the current Episode's `experienceUsages` payload and the successful Episode outcome.
- Feedback stages included `presented`, `adopted`, `executed`, and `outcome` (with `retrieved` also present); outcome status was `success`.
- Reconciliation result: `experience_reconciled`; `candidateRecall.directUsageCount = 1`.

## Scope and limitations

This run specifically closes the previously failing runtime-feedback assertion. The first live test case (routine single-read must not create an ungrounded Candidate) was intentionally skipped by the name filter; its earlier result remains a separate validation record.

The run output was reported by the operator in the conversation. The temporary local logs were not copied into this repository:
- `%LOCALAPPDATA%\\Temp\\starnight-learning-usage-fix-driver.log`
- `%LOCALAPPDATA%\\Temp\\starnight-experience-usage-fix.log`

No local files were modified by this run, and no local commit or push was made by the operator. This document records the reported result; it does not claim independent access to those temporary logs.
