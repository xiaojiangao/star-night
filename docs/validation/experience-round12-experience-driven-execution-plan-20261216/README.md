# Round 12 — Experience-Driven Execution Validation

**Status:** Design baseline; not ready for live experiment  
**Date:** 2026-12-16  
**Branch:** `feat/round12-experience-driven-execution`  
**Parent evidence:** Round 11 (`493aa0b0bf21d578e88f7e3b1e4b9c95fc8a0e75`)  
**Scope:** Validate local Experience matching and Experience-led execution before changing production Runtime behavior.

## 0. Decision carried forward

Round 11 did not demonstrate a task-level quality or time benefit from manually curated prose Experience: Control and Treatment both delivered 10/12 correctly; Treatment median time was 3.3% slower and mean tokens 3.8% lower. Treatment also introduced one incorrect delivery. Therefore Round 12 must not repeat "append more Experience text to the model prompt" as its central intervention.

Round 12 tests a different hypothesis:

> A verified Experience should be executable as a Runtime-owned strategy. The Runtime should match it locally, select the required Capability, and execute deterministic parts without asking a model to rethink them. A model is invoked only for unresolved interpretation, dynamic parameter generation, novel reasoning, or recovery.

This document is a test design, not a claim that the proposed architecture is already implemented.

## 1. Responsibility boundary

| Component | Owns | Must not own |
|---|---|---|
| Agent Experience | Problem pattern, intent, rationale, strategy, preconditions, exclusions, sequence, expected outcome, verification intent, risks and evidence | Tool argument values, schemas, parameter templates, invocation protocol |
| Agent Capability | How to execute: tool contracts, parameter schema, parameter sourcing/construction/validation, multi-tool procedure, error handling, result interpretation | The reusable strategic judgment of when/why a strategy should be selected |
| Tool | Actual executable operation and machine-readable input/output contract | Experience lifecycle or task-level strategy |
| Runtime | Local matching, applicability gates, routing, authorization, parameter binding, execution, verification, fallback and trace | Treating retrieval/presentation as proof of use or success |
| Model | On-demand interpretation, dynamic reasoning, parameter generation when needed, analogy and recovery | Mandatory full-task control loop when a verified deterministic plan is sufficient |

Governing rule:

**Experience decides strategy and tool choice; Capability decides how to execute that choice; Tool provides the operation; Runtime coordinates and verifies.**

Actual redacted arguments remain in immutable Episode/tool-call evidence and audit records. They are not copied into Experience strategy.

## 2. One Experience ontology, multiple expression layers

Do not create mutually exclusive storage types or separate stores. One Experience may contain several facets:

- **Principle facet:** why a method works / underlying invariant.
- **Strategy facet:** which approach to choose and under what conditions.
- **Operational facet:** ordered stages and decision points.
- **Capability-linked facet:** which Capability identifiers are required or useful, and why/when to invoke them.

These are facets of a unified Experience, not four unrelated Experience databases. A record may contain one or several facets. Maturity, evidence, applicability and lifecycle remain attached to claims/versions, not inferred from the facet label.

Capability-linked Experience may identify a stable Capability or Tool ID. It must not embed that Capability's argument schema, parameter template, or protocol.

## 3. Experience Execution Plan (EEP)

A verified Experience may produce an **Experience Execution Plan** for Runtime consumption. The plan is a structured strategy proposal, not a bag of tool calls and not an instruction to bypass Runtime controls.

Each step may carry:

- stable step ID and order;
- intent / strategic action;
- selected Capability ID (and optional evidence-backed Tool ID);
- preconditions and applicability checks;
- dependencies on prior step outcomes;
- expected result / postcondition;
- verification requirement;
- risk class and approval requirement;
- fallback / stop condition;
- Experience version and Claim/Evidence references.

A step must not carry concrete tool arguments, argument templates, input schemas, or model-facing protocol instructions. Runtime asks Capability to bind arguments from authorized task/project evidence, validates against the Tool contract, and then calls ToolRuntime.

EEP execution rules:

1. A candidate Experience is never executable merely because it was retrieved.
2. Only Experience versions meeting the predeclared evidence, maturity, scope, and applicability gates may be considered for autonomous execution.
3. Runtime rechecks preconditions against current project state immediately before each consequential step.
4. User authorization and existing approval gates remain authoritative; Experience cannot grant permissions.
5. A failed precondition, unknown dependency, conflicting Experience, unsupported Capability, or uncertain result stops or routes to a safer path.
6. Runtime independently verifies each required postcondition; tool success alone is not task success.
7. All plan decisions and actual actions are traced to Experience version, Capability version, Tool call, evidence, and task outcome.

## 4. Experience Fingerprint (local matching)

A task and an Experience should be represented using a shared, multi-dimensional fingerprint. Do not compress the full Experience into one scalar or treat embedding similarity as applicability.

Fingerprint dimensions:

1. **Goal:** intended outcome and success condition.
2. **Objects:** entities/files/data domains and their roles.
3. **Relations:** dependencies, ownership, authority, sequence, and constraints between objects.
4. **Mechanism:** causal/process pattern that makes the strategy work.
5. **Constraints:** preconditions, exclusions, policy/version/time boundaries, permissions and risk.
6. **Capability:** required or optional Capability identifiers and capability categories.
7. **Outcome/verification:** expected postconditions and how they can be independently checked.

Local index layers:

- discrete labels and inverted indexes for fast candidate filtering;
- structured feature records for object/role/relation matching;
- numeric fingerprints for cheap candidate retrieval;
- constraint/exclusion indexes for applicability rejection;
- Capability indexes for execution readiness;
- optional local embeddings as an additional recall channel, never the sole applicability judge.

The local matching path must not call a hosted LLM. If a local embedding model is used, its compute and latency are measured separately and it must not be mislabeled as zero-cost. Task fingerprint construction should initially use deterministic extraction from available task metadata, project evidence and explicit user intent. If a model is required to understand an ambiguous task, that is a separate on-demand reasoning step, not part of local Experience retrieval.

Matching pipeline:

`Task facts → fingerprint → local candidate recall → constraint/exclusion filtering → applicability & evidence gates → ranked candidates`

Possible outcomes:

- `DIRECT`: conditions and required Capability are satisfied; eligible for EEP execution.
- `ADAPTABLE`: strategy is structurally relevant but differences require explicit adaptation and verification.
- `REFERENCE`: useful background only; must not drive execution.
- `WARNING`: prior failure, risk, or known exclusion applies.
- `REJECTED`: precondition, scope, credibility, or applicability gate fails.

Similarity is only candidate recall. Applicability, evidence, scope, freshness, conflict and risk are separate decisions.

## 5. Execution modes and model routing

The Runtime should select one of four modes based on evidence and task uncertainty:

| Mode | Conditions | Runtime behavior | Model use |
|---|---|---|---|
| **A — Experience-only deterministic execution** | Directly applicable verified Experience; complete EEP; deterministic Capability; parameters resolvable from authorized evidence; postconditions machine-verifiable | Runtime executes the plan through Capability/ToolRuntime | No model call in the task loop |
| **B — Experience strategy + deterministic binding** | Experience determines strategy; Capability can bind most parameters; one bounded interpretation/dynamic field remains | Runtime performs deterministic steps and isolates only the unresolved field | Model only for the unresolved subtask, if needed |
| **C — Experience-guided reasoning** | Changed conditions, analogy, strategy adaptation, ambiguous evidence, or multi-strategy composition | Model reasons within explicit Experience boundaries; Runtime validates plan and execution | Model on demand for complex reasoning |
| **D — Exploration / no applicable Experience** | No candidate passes gates, or prior Experience is insufficient/conflicting | Baseline Agent exploration; successful/failed episode may enter Learning Loop | Model performs normal task reasoning |

A/B/C/D are execution modes, not Experience maturity labels. The model is a replaceable reasoning/parameter-generation resource, not the mandatory owner of the whole workflow.

A key experimental requirement: Mode A must be a genuine zero-model-call task path after task input is available. Do not count an invisible model call in a helper service as deterministic execution.

## 6. Round 12 experimental questions

### Q1 — Can local matching find the right Experience without a hosted model?

Measure candidate Recall@K, Precision@K, top-1 applicability accuracy, rejection accuracy for inapplicable candidates, and latency. Evaluate exact repeats, similar tasks, changed conditions, cross-domain analogies, conflicting Experiences, stale Experiences, and misleading candidates.

The ground truth candidate set must be labeled before the run by reviewers who do not see the matcher output. Separate candidate retrieval from applicability classification.

### Q2 — Can a verified Experience execute deterministic work without a model?

Use tasks with an unambiguous expected outcome, a complete EEP, a known Capability, deterministic parameter sources, and machine-checkable postconditions. Verify zero model calls, correct output, permissions, approval behavior, and safe stop conditions.

Do not force a task into Mode A if it genuinely requires natural-language interpretation or uncertain judgment. Such tasks belong in B or C.

### Q3 — Can the model be reduced to a narrow on-demand module?

Compare full-model baseline with Experience-led execution where the model is only invoked for a declared unresolved subtask (for example, extracting one ambiguous field or evaluating a changed condition). Verify that the model's scope is bounded and the Runtime still owns routing, parameter validation, execution and verification.

### Q4 — Does the system reject misleading or unsafe transfer?

Inject tempting but inapplicable, expired, conflicting, and previously failed Experiences. Verify that local similarity does not bypass constraints and that no consequential operation runs when a hard precondition fails.

## 7. Experimental arms

Use matched task instances with resettable project snapshots. Each task item is assigned a target execution mode and difficulty before testing.

- **C0 — No-Experience baseline:** current normal Agent path, no Experience retrieval/context/plan.
- **C1 — Local-match shadow:** local fingerprinting and matching run, but results are not used to alter execution. Measures retrieval quality and overhead independently.
- **T1 — Experience-led deterministic:** applicable verified Experience + EEP + deterministic Capability; Runtime executes without a model call.
- **T2 — Experience-led hybrid:** Experience chooses strategy; deterministic Capability binding handles known fields; model is called only for a predeclared unresolved subtask.
- **T3 — Full-model with compact Experience reference:** diagnostic comparison only, to determine whether Runtime-led execution adds value beyond providing Experience to the model.

Not every task is eligible for every arm. The test manifest must state eligibility and expected mode in advance. Do not compare a deterministic task against an intrinsically ambiguous task and call the difference an Experience gain.

For T1/T2, also include a **Capability-only control** where practical: same deterministic Capability and input facts, but no Experience strategy selection. This distinguishes the value of Experience from the value of simply hard-coding a workflow or improving a tool.

## 8. Task-set design

Build task families across these dimensions:

- exact repeat with changed file names/IDs;
- similar task with changed object roles;
- changed policy/version/precondition;
- cross-domain structural analogy;
- negative transfer (similar surface, different causal mechanism);
- stale or overturned Experience;
- conflicting Experience versions;
- deterministic multi-step operation;
- ambiguous parameter requiring limited model assistance;
- failure recovery and fallback;
- approval-required write operation;
- multi-file consistency and independent verification.

Each task item needs:
- stable task ID and family;
- source project fixture and immutable initial-state hash;
- expected outcome and independent acceptance script/rubric;
- preassigned D1–D5 plus five dimension scores and rationale;
- gold relevant / irrelevant / warning Experience IDs;
- permitted execution modes and eligible arms;
- expected Capability IDs and parameter provenance;
- model-call allowance (zero for T1; explicitly bounded for T2);
- safety/approval requirements;
- reset and replay instructions.

Avoid ceiling-effect tasks where the Control arm is already trivially perfect. Include enough independent task families to prevent one fixture from dominating results.

## 9. Metrics

### Primary value outcomes

Keep the three value dimensions separate:

- `AccuracyGain(d) = SuccessRate_Treatment(d) - SuccessRate_Control(d)` (percentage points).
- `TimeReduction(d) = 1 - MedianTime_Treatment(d) / MedianTime_Control(d)`.
- `TokenReduction(d) = 1 - TotalTokens_Treatment(d) / TotalTokens_Control(d)`.

Quality is the guardrail. Faster/cheaper but incorrect, incomplete, unsafe, or unverified output is not a win. Include all Experience retrieval/indexing/model overhead in end-to-end time and tokens; also report task-loop-only cost.

For T1, report model tokens as zero only if provider/runtime traces prove zero model calls; local CPU/GPU matching and deterministic processing still have measurable time and resource cost.

### Local matching

- Recall@1 / Recall@K;
- Precision@K;
- top-1 applicability accuracy;
- false acceptance rate for inapplicable/stale/conflicting Experience;
- false rejection rate for applicable Experience;
- fingerprint construction and retrieval latency;
- local CPU/GPU/memory cost and index size.

### Execution quality and autonomy

- EEP validity and completeness;
- precondition gate correctness;
- parameter provenance and schema-validation pass;
- capability selection accuracy;
- postcondition/independent verification pass;
- safe-stop and fallback correctness;
- unauthorized or premature side-effect count (must be zero);
- deterministic task completion rate with zero model calls;
- hybrid model calls per task and percentage of work delegated to model;
- repeated exploration, failed tool calls, rework, recovery success.

### Difficulty interaction

Preassign D1–D5 with the existing five-dimensional rubric. Analyze `Treatment × Difficulty` interaction only when there are multiple independent task items and repeated matched runs per level. A positive interaction is a hypothesis, not an assumption. Sparse cells are descriptive/inconclusive.

## 10. Instrumentation and evidence requirements

Every run must preserve:
- code commit and clean/dirty source-tree assertion;
- task manifest, fixture hash and reset verification;
- configured provider/model and actual served model from each response;
- Experience candidate IDs, versions, fingerprints, match features, exclusions and final classification;
- EEP version and every step's precondition/decision;
- Capability ID/version, parameter source references, schema validation result (never put parameter templates in Experience);
- Tool calls, actual redacted arguments, approval decisions, outputs and failures;
- model calls and provider-reported input/output/total tokens;
- end-to-end and stage-level timings;
- final files/state hashes and independent acceptance evidence;
- outcome: success, partial, failed, blocked, timeout, unsafe-stop, or unverified.

No model self-report, marker, telemetry tool, or matching tool call is accepted as proof that Experience was used. Causal attribution must come from Runtime-controlled EEP selection and step-to-Tool execution traces, with independent task outcome verification.

The actual served model must be pinned or verified per response. A configured alias alone is insufficient.

## 11. Readiness gates — do not start the live experiment until all pass

### Gate A — Architecture and schema
- Experience / Capability / Tool / Runtime ownership is explicit in code and docs.
- Experience schema and extraction reject argument/schema/parameter fields deterministically.
- EEP schema contains strategy and evidence references but no concrete arguments or parameter templates.
- Episode evidence retains original redacted arguments independently.
- Fingerprint schema and deterministic local index contract are specified.

### Gate B — Runtime safety and execution
- EEP execution is host/runtime controlled, not free-form model tool scripting.
- Every step rechecks preconditions, permissions, project scope, approval and risk.
- Capability binds and validates arguments against Tool schema.
- Failure, stale/conflict, missing capability, timeout and verification failure stop or safely recover.
- No side effect can occur solely because an Experience matched.

### Gate C — Deterministic test suite
- Unit tests cover fingerprint construction, local retrieval, applicability/exclusion, EEP validation, parameter ownership, mode routing, zero-model path and fallback.
- Integration tests cover real ToolRuntime execution, approvals, verification, audit linkage and replay/idempotency.
- Negative tests prove wrong/stale/conflicting Experience cannot execute.
- CI passes on the exact tested commit.

### Gate D — Experiment harness and fixtures
- Task fixtures are independent, resettable and hash-verified.
- Gold Experience labels and independent acceptance criteria are prepared before execution.
- Arms are matched and randomized; task eligibility is predeclared.
- Provider usage, actual model identity, wall time and all Experience overhead are captured.
- Raw evidence is persisted and sufficient to reproduce each result.

### Gate E — Credentials and live provider
- A live DeepSeek credential is available through the existing secure local mechanism; never store or print it.
- A preflight call verifies the actual served model and token usage.
- No test silently falls back to Mock, a different provider, or a different model.
- Live provider is required for T2/T3; T1 must prove zero provider/model calls.

**Only when Gates A–E pass should the live Round 12 experiment begin.** If a gate fails, report the exact blocker and fix it before asking the user to run or approve the experiment.

## 12. Decision rules after the experiment

- If local matching is weak or unsafe, improve fingerprint/constraints before enabling autonomous execution.
- If T1 cannot complete eligible deterministic tasks with zero model calls, do not claim Experience-led execution.
- If T1 succeeds but Capability-only control performs identically, the result supports deterministic tooling but does not yet establish Experience's incremental value.
- If T2 reduces model calls/tokens but harms correctness, it fails the quality guardrail.
- If T2 preserves quality and reduces end-to-end time/tokens across repeated task families, it supports on-demand model routing.
- If negative-transfer controls execute an inapplicable Experience or cause an unsafe side effect, stop and fix the safety boundary before broader testing.
- Do not merge any stacked PR or promote any Experience architecture based solely on deterministic unit tests or successful CI.

## 13. Relationship to the existing seven chapters

This plan does not create an eighth chapter. Integrate its concepts into the existing seven-chapter design:

- Chapter 1: unified Experience ontology, facets, and value proposition.
- Chapter 2: extraction and learning of principle/strategy/operational/capability-linked facets; EEP proposal generation.
- Chapter 3: structural fingerprint, analogy, transfer boundary and negative-transfer rejection.
- Chapter 4: local matching, applicability gates, EEP routing and on-demand model modes.
- Chapter 5: evidence, trust, independent verification, lifecycle and safe execution gates.
- Chapter 6: SQLite persistence, fingerprint indexes, EEP trace and Capability references.
- Chapter 7: Round 12 task set, arms, metrics, readiness gates and acceptance.

The existing seven-chapter design remains authoritative. This Round 12 plan is its experimental protocol and does not replace or expand the chapter count.
