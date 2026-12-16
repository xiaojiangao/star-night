# Agent Experience / Capability / Tool Boundary

**Status:** Accepted architectural correction  
**Date:** 2026-12-16  
**Scope:** Experience learning, retrieval, Runtime usage attribution, and future Capability design.

## Decision

StarNight separates three responsibilities:

1. **Agent Experience — strategy and judgment.** Records what should be done, when, why, in what order, under which conditions, and what outcomes or risks were observed. It may identify a tool by its stable tool name when that choice is part of the reusable strategy.
2. **Agent Capability — methods of execution.** Owns how to perform an action: tool contracts, parameter schemas, argument construction, parameter validation, call protocols, multi-tool procedures, error handling, and result interpretation. The current Runtime may rely on the model's general capability for this work; a first-class Capability subsystem can be added later.
3. **Tool — executable interface.** Exposes the actual operation and its machine-readable contract to the Runtime/model.

**Runtime coordinates them:** structure the task, retrieve and assess Experience locally, select an execution mode, translate an eligible Experience strategy into a Runtime-controlled Experience Execution Plan, ask Capability to bind and validate parameters, execute through ToolRuntime, independently verify the result, and preserve the trace. The model participates only when interpretation, dynamic parameter generation, adaptation, or novel reasoning is actually required.

The governing rule is:

> Experience decides strategy and tool choice; Capability decides how to execute that choice; Tool provides the operation; Runtime coordinates and verifies.

## Experience data contract

An Experience strategy step may contain:

- stage / phase;
- action or intent;
- selected tool identifier (optional, and only when supported by actual Episode evidence);
- preconditions and applicability;
- expected outcome;
- verification method;
- evidence references.

An Experience strategy step must not contain:

- concrete tool arguments or argument templates;
- tool input schemas or parameter schemas;
- parameter-generation or parameter-mapping recipes;
- tool protocol details that belong to the tool contract or Capability.

Actual arguments remain in immutable Episode/tool-call evidence and execution audit records. Their presence in an Episode does not make them Experience knowledge. The extraction boundary receives tool identity and status as evidence of tool choice, not the argument payload.

At persistence time, Runtime strips Capability-owned fields from model-proposed strategy objects. This is a deterministic boundary, not a prompt-only convention. Retrieval/context assembly also never exposes legacy parameter fields from older Experience versions.

## Usage attribution

Retrieval and presentation do not prove adoption. A tool call that happens to match a past tool name does not prove Experience use either.

The Round 8 explicit telemetry-tool path and Round 9 same-turn inline marker path both failed the natural-use gate with the real DeepSeek model:

- Round 8: the model did not naturally call the standalone `experience.select_strategy` tool.
- Round 9: 0 of 87 Experience-context turns emitted the inline marker; Treatment had 13/15 correct tasks versus Control's 15/15 and was slower in all 15 matched pairs.
- Deterministic tests validated parsing and conservative attribution, but did not establish natural use or task benefit.

Therefore neither model self-report mechanism is accepted as the product's Experience integration contract. PR #13 remains a failed Draft experiment and must not be merged as evidence of Experience capability.

Current trustworthy usage evidence is limited to:
- retrieved: Runtime selected an Experience candidate;
- presented: the model request containing that Experience context completed;
- outcome: the enclosing task's independently verified result.

Do not infer adopted/executed from context presence, a matching tool name, model prose, or a self-report marker. A future adopted/executed signal must arise from an observable Runtime-controlled plan/operation whose execution is causally linked to the Experience strategy, not from an extra telemetry action or unverified model declaration.

Round 10 isolates retrieval/matcher overhead, context placement/format, and the potential value of a known-good compact Experience. Until those results exist, Experience retrieval/presentation is an experimental input, not a demonstrated capability.
## Compatibility and evidence

- Existing Episode snapshots and tool-call audit rows retain their actual redacted arguments for audit and replay evidence.
- New Experience extraction receives only evidence-backed tool names and statuses.
- Legacy Experience versions may still contain parameter fields; they are ignored in context and removed when a new strategy version is produced.
- The migration does not delete historical Episode evidence or rewrite immutable versions.
- Tool schemas remain owned by the Tool Registry; a future Capability subsystem may add reusable argument-construction knowledge without moving it into Experience.

## Acceptance criteria

1. Extracted Experience can preserve an evidence-backed tool choice without preserving any tool arguments.
2. A model that returns `toolArguments`, `arguments`, or parameter/schema fields cannot persist them in Experience strategy.
3. Experience context can expose the selected tool identifier without exposing legacy parameter fields.
4. The same selected tool may receive different valid arguments on different tasks and still be attributed to the same adopted strategy.
5. A matching tool call without explicit Experience adoption/attribution is not counted as Experience use.
6. An approval-pending call is not counted as executed until approval and actual execution complete.
7. Episode evidence and execution audit retain their original argument records independently of Experience.


## Product value and evaluation

The value proposition of Agent Experience is measured by three separate outcomes:

1. **Accuracy / delivery quality:** improve independently verified task correctness.
2. **Time:** reduce end-to-end time to an accepted, verified deliverable.
3. **Tokens:** reduce total model-token consumption, including Experience-specific retrieval and matching overhead.

A further research hypothesis asks whether these benefits grow as task difficulty increases. This is measured as a Treatment × Difficulty interaction across preassigned D1–D5 task strata; it is not assumed to be positive and is not a substitute for the three primary outcomes.

Accuracy and delivery quality are the guardrail: lower time or token consumption does not count as a benefit if task quality materially degrades. Retrieval/presentation events and model self-reports are not evidence of task benefit. The measurement protocol is specified in [Agent Experience Value Model and Evaluation Framework](agent-experience-value-and-evaluation.md) and applied to Round 10 in the context-ablation plan.


## Experience facets, execution plan, and local fingerprint

Experience remains one unified ontology. A record may express multiple facets:

- **Principle:** why a method works and which invariant it relies on.
- **Strategy:** what approach to choose, when, and why.
- **Operational:** the reusable sequence, decision points, and recovery logic.
- **Capability-linked:** which Capability is relevant and under what conditions.

These are overlapping facets, not mutually exclusive Experience types or separate stores. They do not move Capability-owned parameter schemas or argument construction into Experience.

A verified Experience may inform an **Experience Execution Plan (EEP)**. The EEP expresses strategic steps, preconditions, dependencies, selected Capability identifiers, expected postconditions, verification, risk/approval requirements, and fallback conditions. It must not contain concrete tool arguments, argument templates, input schemas, or tool protocol details. Runtime validates and executes the plan; a retrieved Experience is never executable solely because it matched.

A task and an Experience may share a multi-dimensional **Experience Fingerprint** across goal, objects, relations, mechanism, constraints, Capability requirements, and outcome/verification. Local indexes may combine discrete labels, structured features, numeric fingerprints, exclusion constraints, Capability indexes, and optional local embeddings. Similarity is candidate recall only; applicability, evidence, freshness, scope, conflicts, and risk must be checked separately. Hosted-model calls are not part of local matching.

## Runtime execution modes and on-demand model use

Runtime selects the least expensive safe mode supported by evidence:

1. **Experience-only deterministic execution:** verified directly applicable Experience, complete EEP, deterministic Capability, resolvable parameters, and machine-verifiable postconditions. Runtime executes without a model call.
2. **Experience strategy + deterministic binding:** Experience fixes the strategy; Capability/Runtime bind known parameters; invoke a model only for a bounded unresolved field or interpretation if needed.
3. **Experience-guided reasoning:** use a model for changed conditions, analogy, strategy adaptation, conflicting evidence, or novel composition, while Runtime retains validation and execution authority.
4. **Exploration:** when no Experience is applicable or trustworthy, use the normal Agent path and learn from the resulting Episode.

The model is an on-demand reasoning/parameter-generation resource, not the mandatory owner of every task. Runtime must preserve permission, project scope, approval, risk, precondition, and independent verification gates in every mode. If a precondition fails, a required Capability is missing, or verification is uncertain, Runtime stops or takes an explicitly authorized fallback rather than blindly following Experience.

