# Focused DeepSeek adaptation validation — single-step run

- **Date:** 2026-12-22
- **Code under test:** `486dae1eb98e42fa2c8ab9988307fa2bebcc5841`
- **Archive commit:** `7cf27c2d7b14a44bdc1f68dba72ca5d51a95a6f1`
- **Model:** `deepseek-flash`
- **Execution:** local Windows run; credential decrypted from StarNight Electron safeStorage and passed only to the child test process.
- **Result recorded in this folder:** 1/1 passed, 0 failed; test duration 11.34 seconds (TAP total 11.75 seconds).

## What this archived run validates

The archived `run-output.log` records one live DeepSeek case from `tests/experience-adaptation-deepseek.integration.test.mjs`. It creates a temporary project and a Verified, evidence-backed source Experience containing a read-only `file.read` method. The current task changes the wording from “排查” to “核查” and supplies a current report path and task-specific values.

The test requires all of the following:

1. Experience planning selects `experience_plan` through a model-reviewed adaptation (`model_reviewed_adaptation`).
2. The adaptation is marked reviewed and includes a task-bound `file_read_current_task_input` required check.
3. The adapted WorkPlan executes successfully and its adaptation verification passes with evidence.
4. The final AgentRun is `done` with `verification.status=verified`.
5. The answer contains the temporary report's unique marker, summary, detail and date-window values.
6. The AgentRuntime technical verification includes a successful `work_plan_adaptation` check.

The temporary project is removed by the test. No existing project files are changed. The API credential is not printed or committed.

## Subsequent multi-step coverage — not part of this archived run

After this run, the branch added a second opt-in live DeepSeek case for adapting a two-step `file.search` → `file.read` method. It asserts that the model-generated read step depends on every adapted step mapped from the source search prerequisite. **That second case is not represented in this folder's 1/1 terminal log and must not be counted as passed yet.**

The deterministic production WorkPlan regression suite now separately exercises explicit dependencies, implicit sequential dependencies, and split-step prerequisite preservation. CI passing those fixture tests does not establish that DeepSeek itself generated and executed the multi-step adaptation.

## Evidence

See [run-output.log](./run-output.log) for the complete terminal output of the single-step run.

## Limits

This archived run validates one focused live-model case for adapting a single read method to a reworded report-check task and verifying the current task file. It does **not** establish broad semantic generalization, multi-step method adaptation, diagnosis correctness, cross-condition maturity, or safe adaptation for write-capable tools. It also does not replace the separate positive/negative transfer benchmark or the three-independent-Root-Workflow Verified promotion gate.
