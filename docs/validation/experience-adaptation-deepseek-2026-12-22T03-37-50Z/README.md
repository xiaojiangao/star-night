# Focused DeepSeek adaptation validation

- **Date:** 2026-12-22
- **Code under test:** `486dae1eb98e42fa2c8ab9988307fa2bebcc5841`
- **Archive commit:** `7cf27c2d7b14a44bdc1f68dba72ca5d51a95a6f1`
- **Model:** `deepseek-flash`
- **Execution:** local Windows run; credential decrypted from StarNight Electron safeStorage and passed only to the child test process.
- **Result:** 1/1 passed, 0 failed; test duration 11.34 seconds (TAP total 11.75 seconds).

## What this validates

The opt-in test `tests/experience-adaptation-deepseek.integration.test.mjs` creates a temporary project and a Verified, evidence-backed source Experience containing a read-only `file.read` method. The current task changes the wording from “排查” to “核查” and supplies a current report path and task-specific values.

The test requires all of the following:

1. Experience planning selects `experience_plan` through a model-reviewed adaptation (`model_reviewed_adaptation`).
2. The adaptation is marked reviewed and includes a task-bound `file_read_current_task_input` required check.
3. The adapted WorkPlan executes successfully and its adaptation verification passes with evidence.
4. The final AgentRun is `done` with `verification.status=verified`.
5. The answer contains the temporary report's unique marker, summary, detail and date-window values.
6. The AgentRuntime technical verification includes a successful `work_plan_adaptation` check.

The temporary project is removed by the test. No existing project files are changed. The API credential is not printed or committed.

## Evidence

See [run-output.log](./run-output.log) for the complete terminal output.

## Deterministic multi-step regression coverage

The production WorkPlan regression suite separately exercises multi-step model-reviewed adaptation. It verifies preservation of explicit dependencies, the compiler's implicit sequential dependencies, and all adapted steps when one source prerequisite is split into multiple task-specific steps. Removing any required edge causes fail-closed fallback to full exploration. These are deterministic fixture tests, not claims that the live DeepSeek case above generated a multi-step plan.

## Limits — do not overgeneralize

This is one focused live-model case for adapting a single read method to a reworded report-check task and verifying the current task file. It does **not** establish broad semantic generalization, multi-step method adaptation, diagnosis correctness, cross-condition maturity, or safe adaptation for write-capable tools. It also does not replace the separate positive/negative transfer benchmark or the three-independent-Root-Workflow Verified promotion gate.

The deterministic CI workflows validate regression coverage and syntax; the live DeepSeek test was run locally and is not claimed as a CI execution.
