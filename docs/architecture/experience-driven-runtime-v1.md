# StarNight Experience-Driven Runtime v1

**Status:** New architecture baseline
**Date:** 2026-12-16
**Branch:** `feat/experience-driven-runtime-v1`
**Base:** `integration/experience-foundation-v1`

## Objective

StarNight's Experience system evolves the Runtime's way of organizing and completing work.

As verified Experience accumulates, a user task should increasingly produce a clear, reliable execution plan: required steps, each step's objective and operations, ordering and dependencies, preconditions, expected outputs, verification, failure handling and final settlement.

The first phase is about **Runtime knowing how to organize work**. It does not require Runtime to invent every operational capability, and it does not require an LLM to provide the plan. Existing tools/capabilities may perform operations; accumulated Experience is the source of reusable working methods.

## Causal hypothesis

Verified Experience accumulates
-> local retrieval and applicability checks find relevant Experience
-> Runtime assembles a task-specific execution plan
-> Runtime follows and controls the plan
-> repeated planning and unnecessary attempts decline
-> task completion quality improves while elapsed time and token use decline
-> verified outcomes improve future Experience.

The benefits are coupled:
1. Reusing proven order and methods reduces omissions and improves completion.
2. Local structured retrieval avoids asking a model to rediscover known work patterns.
3. A pre-organized plan reduces open-ended model exploration and unnecessary tool/model turns.
4. Fewer redundant interactions reduce latency and tokens.

These are hypotheses to test. Correctness and strict completion are quality gates; efficiency cannot compensate for lower quality.

## Responsibility boundaries

- **Experience:** reusable, evidence-backed working methods, conditions, ordering, expected outcomes, verification and failure boundaries.
- **Experience Engine:** local candidate retrieval, applicability, difference/negative-transfer checks, composition and version selection.
- **Execution Planner:** turns applicable Experience and the current task into a task-specific plan.
- **Runtime Controller:** owns step state, dependencies, scheduling, retries, branches, checkpoints, recovery and settlement.
- **Capability / Tool Runtime:** performs available operations. Experience may reference stable capability/tool identifiers, but does not own schemas, argument templates or protocols.
- **Verification & Settlement:** determines whether each step and the whole task meet their completion criteria.
- **Experience Learning:** derives candidate improvements from immutable execution evidence and lifecycle gates.

**Execution Plan is not Experience.** Experience is reusable knowledge; a plan is the instance created for one task.

## First-phase plan contract

The Runtime-owned plan must describe work, not merely list tool calls. Each step should include:

- `id`, `objective` / `intent`
- `inputs`, `preconditions`
- `operations` (what work must happen, not necessarily low-level arguments)
- `expectedOutputs`, `verification`
- `dependsOn`, optional `branchConditions`
- `failureHandling` / `fallback`
- `risk` and approval requirements where applicable
- optional references to existing capabilities/tools

The plan must support logical, research, analysis and decision steps even when no direct tool binding exists. Capability references are optional execution bindings, not the definition of the plan. Never embed tool schemas, concrete arguments or protocol details.

## Model participation

Runtime decides whether an LLM is needed for a particular subtask. Experience is not default prose injected into a prompt for the model to decide whether to follow.

- **direct:** Runtime can execute/coordinate the step without a model call.
- **bounded-assistance:** a model supplies only a narrowly specified missing input or transformation.
- **targeted-reasoning:** a model answers a specific question required by the plan.
- **full-exploration:** no applicable Experience exists, applicability is uncertain, or a safe plan cannot be formed.

Model participation is a Runtime execution policy, not an intrinsic Experience type. The first phase does not require Runtime to create new operational capabilities; it must avoid unnecessary model calls when existing logic and operations are sufficient.

## Applicability and safety

- Only mature eligible Experience (currently Verified / Accepted) can drive execution plans.
- Candidate, Contested and Overturned Experience are excluded from normal execution retrieval.
- Local retrieval is provider-free by default. FTS/fingerprints generate candidates; deterministic checks enforce project scope, lifecycle, hard constraints, exclusions, freshness and evidence requirements.
- Similarity alone never authorizes execution or proves transferability.
- Differences and negative-transfer risks must be explicit.
- Missing preconditions, conflicts, unavailable operations or failed verification trigger safe fallback/escalation.
- Completion is determined from observable evidence, not merely successful tool return.

## RSI boundary

The first RSI effect is **improvement of Runtime work organization through Experience**, not autonomous source-code modification.

Learning compares expected and actual step outcomes, identifies redundant/missing/ineffective steps, and proposes Experience revisions. Candidate improvements remain subject to evidence validation and lifecycle transitions: Candidate -> Verified -> Accepted, with Contested / Overturned for disputes and invalidation.

Later phases may use validated evidence to propose changes to Runtime mechanisms themselves. That is outside first-phase acceptance.

## Measurement

Compare no-Experience full-agent baseline with Experience-driven Runtime under matched tasks and equivalent verification. Measure:
- task correctness and strict completion (quality gates);
- end-to-end time;
- input, output and total tokens;
- model calls and tool calls;
- redundant/retried exploration steps;
- Experience-based plan rate and direct/no-model completion rate;
- escalation/fallback and negative-transfer rates;
- results by task difficulty.

Report per-task outcomes and distributions. The expected benefit should become more visible as task complexity and avoidable exploration increase; experiments must demonstrate this.

## First-phase acceptance

1. Applicable mature Experience produces a structured plan without asking an LLM to rediscover the known sequence.
2. Every required step has an objective, operations, dependencies/preconditions, expected outputs and verification.
3. Runtime owns execution state and final settlement.
4. Steps executable with existing Runtime logic/operations do not invoke a model unnecessarily.
5. Changed conditions, negative transfer, failures and failed verification trigger safe fallback rather than blind replay.
6. Tasks without applicable Experience retain a safe full-agent fallback and can generate evidence for future Experience.
7. Matched experiments show no regression in correctness/strict completion and measure time/token improvements as Experience accumulates.

## Immediate engineering sequence

1. Audit legacy PRs and classify preserve/adapt/supersede/reject.
2. Map Experience, fingerprints, EEP, CapabilityRuntime, AgentRuntime, tool loop and settlement to the responsibilities above.
3. Identify the smallest production path for mature Experience -> task plan -> Runtime execution/control.
4. Broaden the plan contract beyond mandatory Tool/Capability steps.
5. Wire plan execution into the real AgentRuntime lifecycle, Episode evidence and Root Workflow Settlement.
6. Build matched progressively harder tasks and compare baseline full-agent with Experience-driven Runtime.
