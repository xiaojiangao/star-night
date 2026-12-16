# Agent Experience Value Model and Evaluation Framework

**Status:** Proposed evaluation baseline  
**Date:** 2026-12-16  
**Placement:** Chapter 7 — Experiment Design and Acceptance (supplement; does not create an eighth chapter)

## 1. Core value proposition

Agent Experience is valuable when, for equivalent tasks and under the same acceptance standard, it helps the Agent:

1. **Become more accurate:** improve task correctness, delivery quality, and independent verification.
2. **Finish faster:** reduce end-to-end time to an accepted, verified result.
3. **Use fewer tokens:** reduce total model-token consumption required to produce that result.

A fourth research property tests how these benefits change as task difficulty increases:

4. **Difficulty-scaled gain:** determine whether the advantage of using Experience grows with task difficulty.

The first three are value outcomes. Difficulty-scaled gain is an interaction/research property, not a fourth interchangeable efficiency metric. The hypothesis that gains grow with difficulty must be tested, not assumed.

> Experience should make the Agent more accurate, faster, and more token-efficient; its value may become more pronounced as tasks become harder.

## 2. Matched comparison

For task item i at difficulty d, compare:
- Control: Experience is not retrieved or injected.
- Treatment: the specified Experience path is enabled.

Keep the task, initial state, model/version, tool registry, permissions, context budget, and independent acceptance criteria matched. Randomize run order where practical, reset mutable state between runs, and repeat each task. Record model/provider changes and failed or incomplete runs rather than silently dropping them.

Experience retrieval, semantic matching, context assembly, learning-related calls, retries, and other Experience-specific overhead are part of Treatment's end-to-end cost. Also report task-loop-only cost separately to explain where overhead occurs.

Correctness must be determined from independent inspection of resulting files/state and predefined acceptance criteria. A model's self-report, a retrieval event, harness accepted field, or a successful tool call alone is not proof of task success.

## 3. Primary value metrics

For each difficulty stratum, report paired task-level results and aggregate distributions.

### 3.1 Accuracy / quality

Report at least task success rate, independent verification pass rate, delivery-quality score against a task-specific rubric, user acceptance when available, rework, and material defect rate.

AccuracyGain(d) = SuccessRate_Treatment(d) - SuccessRate_Control(d)

Report the absolute percentage-point difference and uncertainty interval. Do not hide quality regressions inside a composite score.

### 3.2 Time

Measure wall-clock time from task start to independently verified deliverable, including Experience retrieval/matching and retries.

TimeReduction(d) = 1 - MedianTime_Treatment(d) / MedianTime_Control(d)

Report end-to-end and task-loop-only time, plus timeout/failure rates. A failed or incomplete task is not a fast success; report it as a quality failure and retain its observed cost.

### 3.3 Tokens

Count actual provider-reported input and output tokens across all model calls attributable to the task, including Experience retrieval/matching, task execution, retries, and learning calls when they occur within the measured workflow.

TokenReduction(d) = 1 - TotalTokens_Treatment(d) / TotalTokens_Control(d)

Report input, output, total tokens, model-call count, and provider-reported versus estimated usage separately. Do not substitute character counts for actual token usage when provider usage is available.

Tool-call count is a useful diagnostic metric, not a replacement for token cost or task success.

## 4. Quality guardrail and interpretation

Accuracy and delivery quality are the quality gate. Time and token savings count as benefits only when Treatment is non-inferior on predefined quality criteria.

A faster or cheaper run that produces an incomplete, incorrect, or unverifiable deliverable is not an efficiency win.

Report the three outcomes separately. Do not collapse them into a single weighted score until empirical data and stakeholder priorities justify defensible weights.

## 5. Difficulty model

Assign task difficulty before running either arm. Difficulty must describe intrinsic task demands, not how easy a particular Agent run happened to find the task.

Score each dimension from 1 (low) to 5 (very high):

| Dimension | What to assess |
|---|---|
| Goal / dependency complexity | Number and coupling of objectives, stages, and prerequisites |
| Tool / action complexity | Need to select, sequence, coordinate, and recover across tools |
| Uncertainty / change | Missing information, ambiguity, changing conditions, unknowns |
| Reasoning / transfer | Cross-file relationships, causal reasoning, analogy, novel combinations |
| Verification / recovery | Difficulty of independently checking results and recovering from errors |

Record the five dimension scores and a short evidence-based rationale. Use the overall level as a predeclared stratum, not as a substitute for the dimension vector. Suggested levels:

- **D1 — Simple:** one clear goal, known operation, straightforward verification.
- **D2 — Routine:** several bounded steps and limited decisions.
- **D3 — Complex:** multiple tools or files, dependencies, and non-trivial verification.
- **D4 — Highly complex:** multi-stage work, changing constraints, uncertainty, recovery, or cross-file consistency.
- **D5 — Open-ended / novel:** underspecified goal or unfamiliar workflow requiring exploration, transfer, strategy construction, and end-to-end verification.

Do not assign difficulty from prompt length, file count, elapsed time, or observed model failure alone. Those may be task descriptors or outcomes, but are not sufficient difficulty measures.

## 6. Difficulty-scaled Experience Gain

Calculate the three primary gains separately for each difficulty level: AccuracyGain(d) in percentage points; TimeReduction(d) as a relative reduction; TokenReduction(d) as a relative reduction.

Then test whether the Treatment advantage changes with difficulty. A simple descriptive slope is:

GainSlope_X = slope(Gain_X(d) ~ DifficultyLevel)

For repeated matched tasks, prefer a task-level model that includes treatment, preassigned difficulty, and their interaction:

Outcome ~ Treatment + Difficulty + Treatment × Difficulty + Task/Family effects

Use an outcome-appropriate model (for example, logistic for binary success and log-scale or robust analysis for skewed time/token costs). The Treatment × Difficulty interaction is the direct test of whether Experience's effect changes as difficulty rises.

A positive slope is not mandatory for Experience to be useful. Report uncertainty, task-family variation, ceiling/floor effects, and any non-monotonic pattern. Do not claim a general difficulty-growth effect from one task per level or from unmatched tasks.

## 7. Test-set coverage and reporting

Build a stratified suite across D1–D5, with multiple task items per level and repeated matched runs. Include exact repeat, similar-task transfer, changed precondition/condition, negative transfer/misleading prior, failure recovery, conflicting Experience, multi-file and long-horizon work, and open-ended strategy construction.

For every run retain: task ID and family, difficulty vector and rationale, arm, initial-state hash/snapshot, model/provider, Experience IDs and retrieval decisions, independent correctness/quality evidence, verification, wall-clock time, input/output/total tokens, model calls, tool calls, retries, rework, and failure/timeout state.

Report per-task paired results, per-difficulty results, overall results, and task-family breakdowns. Preserve raw run records so aggregate results can be rechecked.

## 8. Acceptance logic

An Experience change is supported only when independent task correctness and delivery quality are not degraded beyond the predeclared tolerance; any claimed time or token benefit is measured end-to-end and includes Experience overhead; results are repeatable across matched runs; negative transfer and failure-recovery cases are reported; and claims match the tested task families and difficulty range.

A claim that Experience becomes more valuable as difficulty increases additionally requires evidence for a positive Treatment × Difficulty interaction, with uncertainty reported. If evidence is insufficient, label the result inconclusive rather than positive or negative.

## 9. Placement in the existing seven-chapter design

- **Chapter 1 — Ontology and cognitive model:** state the three-part value proposition and difficulty-growth research hypothesis.
- **Chapter 4 — Retrieval and Runtime integration:** account for retrieval/context overhead and whether the candidate is worth presenting.
- **Chapter 5 — Trust, validation, and correction:** ground success, quality, and negative-transfer judgments in independent evidence.
- **Chapter 7 — Experiment design and acceptance:** own the matched protocol, difficulty rubric, metrics, analysis, and acceptance gates.

This framework extends the existing seven chapters; it does not introduce a separate subsystem or an eighth chapter.