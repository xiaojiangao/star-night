# Focused DeepSeek adaptation validation

- **Date:** 2026-12-22
- **Code under test:** `486dae1eb98e42fa2c8ab9988307fa2bebcc5841`
- **Archive commit:** `7cf27c2d7b14a44bdc1f68dba72ca5d51a95a6f1`
- **Model:** `deepseek-flash`
- **Execution:** local Windows run; credential decrypted from StarNight Electron safeStorage and passed only to the child test process.
- **Result:** 1/1 passed, 0 failed; test duration 11.34 seconds (TAP total 11.75 seconds).

## What this validates

The opt-in test file `tests/experience-adaptation-deepseek.integration.test.mjs` contains two live DeepSeek cases. Both create temporary projects and use Verified, evidence-backed source Experiences:

- A single-step read method adapts to a reworded report-check task and verifies the current task file.
- A multi-step search-then-read method adapts to the current report task. It requires the generated read step to depend on every adapted step mapped from the source search prerequisite.

Both cases require:

1. Experience planning selects `experience_plan` through a model-reviewed adaptation (`model_reviewed_adaptation`).
2. The adaptation is marked reviewed and includes a task-bound `file_read_current_task_input` required check.
3. The adapted WorkPlan executes successfully and its adaptation verification passes with evidence.
4. Every executed step is verified, and the final AgentRun is `done` with `verification.status=verified`.
5. The answer contains the temporary report's unique marker, summary, detail and date-window values.
6. The AgentRuntime technical verification includes a successful `work_plan_adaptation` check.

The multi-step case additionally checks source-step mappings and dependency preservation in the live model output. The temporary projects are removed by the tests. No existing project files are changed. The API credential is not printed or committed.

## Evidence

See [run-output.log](./run-output.log) for the complete terminal output.

## Deterministic multi-step regression coverage

The production WorkPlan regression suite separately exercises multi-step model-reviewed adaptation. It verifies preservation of explicit dependencies, the compiler's implicit sequential dependencies, and all adapted steps when one source prerequisite is split into multiple task-specific steps. Removing any required edge causes fail-closed fallback to full exploration. These are deterministic fixture tests, not claims that the live DeepSeek case above generated a multi-step plan.

## Limits — do not overgeneralize

These are two focused live-model cases for read-only adaptation: one single-step read and one search-then-read sequence. They do **not** establish broad semantic generalization, complex multi-branch method adaptation, diagnosis correctness, cross-condition maturity, or safe adaptation for write-capable tools. They also do not replace the separate positive/negative transfer benchmark or the three-independent-Root-Workflow Verified promotion gate.

The deterministic CI workflows validate regression coverage and syntax; the live DeepSeek test was run locally and is not claimed as a CI execution.
