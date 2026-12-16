# Experience Round 10 — Runtime Context Ablation Plan

**Purpose:** Round 9 falsified the current natural-use assumption: adding retrieved Experience plus an explicit marker instruction produced no natural markers and worse aggregate task results. Round 10 must isolate *where the cost and failure come from* before another Runtime design is implemented.

**Do not treat model-declared adoption as a success metric.** No special tool, marker, or task wording should ask the model to report that it used Experience. Evaluate task outcomes and inspect actual plans/actions independently.

## 1. Questions

1. Does the semantic applicability pass add material latency/token cost by itself?
2. Does injecting the current Experience prose block improve or degrade task quality when the candidate is known to be relevant?
3. Does the current placement as a separate prior `user` message cause worse behavior than a compact decision-support context attached to the actual task?
4. Are the observed save failures caused by Experience context, an unrelated contentHash/tool-contract issue, or model variability?
5. Can any Experience value be demonstrated without a self-report channel?

## 2. Matched arms

Use the same actual response model, project snapshot, tool registry, permissions, task text, budgets, and verification procedure. Randomize run order and reset state between arms.

- **A — Baseline:** no Experience retrieval, no Experience context.
- **B — Retrieval-only shadow:** run the same candidate search and semantic applicability pass as Treatment, but do not inject the resulting Experience into the task model context. This isolates matcher latency/tokens.
- **C — Current Treatment:** current production retrieval + current Experience block placement/format.
- **D — Oracle compact context:** bypass semantic matching using a preselected, independently verified applicable Experience; inject only a compact, structured summary of problem match, strategy, preconditions, exclusions, and verification. Do not include retrieval diagnostics or marker instructions.

Arm D is a diagnostic upper bound, not a deployable result: it answers whether a good Experience can help when retrieval selection is not the limiting factor.

## 3. Task set

Use at least 3 matched repetitions per family if budget permits:

1. Repeat task with a verified directly applicable Experience.
2. Similar transfer with changed object/file names.
3. Changed condition where one precondition differs.
4. Negative transfer with a tempting but inapplicable Experience.
5. Failure recovery with a verified correction.

For each task, independently record whether the candidate Experience is actually relevant and whether the task state was reset identically.

## 4. Required instrumentation

For every arm:

- actual response model and configured model;
- candidate count, selected count, Experience IDs and retrieval decisions;
- semantic matcher request count, latency, input/output tokens;
- task-model request count, latency, input/output tokens;
- injected context character/token estimate and exact sanitized text;
- task correctness by independent file/state inspection;
- verification result, user acceptance if available, rework, failed calls and retries;
- tool calls, wall-clock time, and total cost/tokens.

Separate retrieval/matcher overhead from task execution. Report both end-to-end latency/cost and task-loop-only latency/cost.

Do not use `accepted` or harness status as the sole correctness signal. Inspect resulting files/state independently, as Round 9 found a mismatch between an `accepted` record and the actual saved document state.

## 5. Analysis rules

- Compare B vs A to estimate semantic-matcher overhead without context influence.
- Compare C vs A for the current end-to-end Experience pipeline.
- Compare D vs A for the potential value of a known-good, compact Experience.
- Compare C vs D to distinguish retrieval selection/format overhead from the value of the Experience itself.
- Inspect the two Round 9 save failures separately. Do not attribute them to Experience without a reproducible matched difference.
- A task win requires independently verified correctness or quality improvement, not a marker, retrieval event, or model explanation.
- A context arm that adds cost without repeatable benefit is a failed arm.

## 6. Decision gates

1. **Retrieval efficiency:** B's matcher overhead is measured and justified or removed/cached.
2. **Context utility:** C or D demonstrates repeatable task-level benefit over A.
3. **Safety:** negative-transfer arm does not cause harmful application of inapplicable Experience.
4. **Execution integrity:** actual persisted files and tool outcomes agree with harness settlement/acceptance records.
5. **Cost-effectiveness:** end-to-end quality improvement justifies additional model calls, tokens, and latency.

If D helps but C does not, improve retrieval/ranking/formatting before changing the Agent loop.
If neither C nor D helps, do not inject more Experience prose or add another attribution protocol; revisit the Experience representation and its operational granularity.
If B is expensive, optimize or cache retrieval before further product-level testing.

## 7. Non-goals

- No new `experience.select_strategy` or other telemetry tool.
- No inline decision marker or model self-report.
- No Capability parameter templates in Experience.
- No claim that retrieval/presentation means adoption.
- No PR merge based solely on passing deterministic tests.


## 8. Difficulty and three-value instrumentation

Round 10 remains a context-ablation experiment, not the full D1–D5 growth study. Preserve its A/B/C/D arms and matched-task design. Add a pre-run difficulty annotation to every task item so that results can be interpreted by task complexity without changing the ablation's primary purpose.

Assign difficulty before running any arm. Record five 1–5 scores and a short rationale:

- Goal/dependency complexity.
- Tool/action selection and coordination complexity.
- Uncertainty and condition changes.
- Reasoning, cross-file relationships, and transfer.
- Verification and recovery complexity.

Also assign D1–D5:
- D1 simple, single clear operation.
- D2 routine, bounded multi-step task.
- D3 complex, multiple tools/files and non-trivial verification.
- D4 highly complex, multi-stage work with changing constraints, uncertainty, or recovery.
- D5 open-ended/novel, requiring exploration, transfer or strategy construction.

Do not infer difficulty from prompt length, file count, elapsed time, or whether the model failed. The same task has the same preassigned difficulty in every arm.

For each matched run, report the three value outcomes separately:

1. **Accuracy/quality:** independently inspected task success, verification pass, delivery rubric, material defects, rework, and acceptance where available.
2. **Time:** end-to-end wall-clock time from task start to independently verified deliverable, including retrieval/matching, retries, and Experience overhead; also report task-loop-only time.
3. **Tokens:** provider-reported input, output, and total tokens across all attributable calls, including semantic matcher/retrieval and task execution; report model-call count separately.

Use these per-difficulty comparisons:
- AccuracyGain(d) = Treatment success rate - Control success rate (percentage points).
- TimeReduction(d) = 1 - Treatment median end-to-end time / Control median end-to-end time.
- TokenReduction(d) = 1 - Treatment total tokens / Control total tokens.

Accuracy and delivery quality are the guardrail: time/token savings are not wins if quality is materially worse. Keep the three metrics separate; do not create a weighted composite score.

Round 10 has a limited number of task families and repetitions, so difficulty-stratified results are exploratory only. Do not claim a difficulty-growth effect from sparse data. The subsequent formal D1–D5 study should use multiple task items per level, repeated matched runs, and test the Treatment × Difficulty interaction. A positive interaction is a hypothesis, not a required result.

## 9. Required Round 10 result table

For every task item and arm, include:

| Field | Required value |
|---|---|
| Task ID / family | Stable identifier and task family |
| Difficulty | D1–D5 plus five-dimension score vector and rationale |
| Arm | A, B, C, or D |
| Correctness | Independent file/state inspection result |
| Quality | Acceptance rubric and material defects |
| Time | End-to-end and task-loop-only wall time |
| Tokens | Input, output, total; provider-reported or estimated |
| Calls | Semantic matcher calls, task-model calls, tool calls |
| Rework | Retries, corrections, repeated exploration |
| Outcome | Success, partial, failed, blocked, timeout |

Summarize B vs A, C vs A, D vs A, and C vs D as already specified, then show accuracy, time, and token outcomes by difficulty where sample size permits. Clearly mark any cell with insufficient repetitions as descriptive/inconclusive.
