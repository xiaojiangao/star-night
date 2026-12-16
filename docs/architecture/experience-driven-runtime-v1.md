# StarNight Experience-Driven Runtime v1

**Status:** New architecture baseline (design decision)
**Date:** 2026-12-16
**Branch:** `feat/experience-driven-runtime-v1`
**Parent:** `feat/round12-readiness-evidence` at `4c770db9e6ba3ef86895c4af1c7623bae1aebd3c`

## 1. Product objective

StarNight's Experience system exists to evolve the Runtime's way of organizing and completing work.

A user task should increasingly produce a clear, reliable execution plan from accumulated, verified Experience:
- what steps are required;
- why each step exists and what it must accomplish;
- ordering, dependencies, branches and preconditions;
- expected outputs and completion checks;
- failure handling, recovery and final settlement.

The first phase is about **Runtime knowing how to organize work**. It does not require Runtime to invent or provide every underlying operational capability, and it does not require an LLM to supply the plan. Existing tools and capabilities may execute operations, but they are not the source of the Runtime's accumulated working method.

## 2. Core causal hypothesis

The intended improvement loop is:

Verified Experience accumulates
-> local retrieval and applicability checks find relevant Experience
-> Runtime assembles a task-specific execution plan
-> the Runtime follows and controls the plan
-> fewer repeated planning decisions and unnecessary attempts are needed
-> completion quality improves while elapsed time and token use decline
-> verified outcomes improve future Experience.

The expected benefits are coupled, not independent:
1. Reusing a proven order and method reduces omissions and improves completion quality.
2. Local, structured retrieval avoids asking a model to rediscover known work patterns.
3. A pre-organized plan reduces open-ended model exploration and unnecessary tool/model turns.
4. Less exploration and fewer redundant interactions reduce latency and tokens.

These are hypotheses to test, not assumed results. Accuracy and strict completion are quality gates; efficiency gains cannot compensate for lower correctness.

## 3. Responsibility boundaries

- **Experience:** reusable, evidence-backed working methods, conditions, ordering, expected outcomes, verification and failure boundaries.
- **Experience Engine:** local candidate retrieval, applicability checks, difference/negative-transfer checks, composition and version selection.
- **Execution Planner:** converts applicable Experience plus the current task into a concrete task-specific plan.
- **Runtime Controller:** owns step state, dependency scheduling, retries, branches, checkpoints, recovery and settlement.
- **Capability / Tool Runtime:** performs available operations. Experience may reference stable capability/tool identifiers, but does not own tool schemas, argument templates or protocols.
- **Verification & Settlement:** determines whether each step and the whole task actually meet their completion criteria.
- **Experience Learning:** derives candidate improvements from immutable execution evidence and subjects them to lifecycle/evidence gates.

An **Execution Plan is not an Experience**. Experience is reusable knowledge; a plan is the instance created for one task.

## 4. First-phase plan contract

The task plan must be Runtime-owned and structured. Each step should describe:

- `id`
- `objective` / `intent`
- `inputs`
- `preconditions`
- `operations` (what work must happen, not necessarily low-level tool arguments)
- `expectedOutputs`
- `verification`
- `dependsOn`
- `branchConditions` where required
- `failureHandling` / `fallback`
- `risk` and approval requirements where applicable

The plan must support non-tool and logical steps as well as executable operations. A step may reference an existing capability, but a capability binding is not mandatory merely to describe the work sequence. The plan must not embed tool schemas, concrete arguments or protocol details.

## 5. Model participation policy

The Runtime decides whether an LLM is needed for a particular subtask. The default is not to send Experience prose to the model and ask it to decide whether to use it.

Possible policies:
- **direct:** Runtime can execute or coordinate the step without a model call.
- **bounded-assistance:** a model is asked only for a narrowly specified missing input or transformation.
- **targeted-reasoning:** a model answers a specific question whose result is required by the plan.
- **full-exploration:** no applicable Experience exists, applicability is uncertain, or a safe plan cannot be formed; use the normal agent path.

Model use is an execution policy selected by Runtime, not an intrinsic classification of an Experience. A single Experience may lead to different policies under different task conditions.

The first phase does not require Runtime to create new operational capabilities. It must nevertheless avoid unnecessary model calls when a verified plan and existing operations are sufficient.

## 6. Experience applicability and safety

- Only eligible mature Experience (currently Verified / Accepted) may drive an executable plan.
- Candidate, Contested and Overturned Experience are excluded from normal execution retrieval.
- Retrieval is local/provider-free by default; lexical/fingerprint matching generates candidates, while deterministic checks enforce project scope, lifecycle, hard constraints, exclusions, freshness and required evidence.
- Similarity alone never authorizes execution or proves transferability.
- Differences from the source task and negative-transfer risks must be explicit.
- Missing preconditions, insufficient evidence, unavailable operations, conflicting facts or failed verification trigger a safe fallback/escalation.
- Every step and final result must be settled from observable evidence, not merely a successful tool return.

## 7. Learning and RSI boundary

The first RSI effect is **improvement of Runtime work organization through Experience**, not autonomous source-code modification.

Learning records successful and failed execution episodes, compares expected and actual step outcomes, identifies redundant/missing/ineffective steps, and proposes Experience revisions. New or changed Experience remains subject to evidence validation and lifecycle transitions:
Candidate -> Verified -> Accepted, with Contested / Overturned available for disputes and invalidation.

A later phase may use validated evidence to propose changes to Runtime mechanisms themselves. That is outside the first-phase acceptance boundary.

## 8. Measurement

Compare a no-Experience full-agent baseline with Experience-driven Runtime under matched tasks, equivalent verification and repeated trials.

Required metrics:
- task correctness and strict completion rate (quality gates);
- end-to-end elapsed time;
- total input, output and total tokens;
- model call count and tool call count;
- redundant/retried exploration steps;
- percentage of steps/tasks planned from Experience;
- direct execution / no-model completion rate;
- escalation and fallback rates;
- Experience applicability and negative-transfer rates;
- performance by task difficulty.

Report distributions and per-task outcomes, not only averages. The expected pattern is that the benefit of mature Experience becomes more visible as task complexity and the amount of avoidable exploration increase. This must be demonstrated experimentally.

## 9. Disposition of previous work

Previous work is retained as historical evidence and reusable implementation, but it is not automatically accepted as the new architecture.

### Preserve and audit for integration
- Experience domain, immutable versions, Episodes, Claims, Evidence and Usage.
- Project isolation and lifecycle gates.
- Episode reconstruction, evidence-backed learning and candidate extraction.
- Root Workflow Settlement, verification and approval/recovery foundations.
- Experience / Capability / Tool separation.
- Local fingerprint structures and deterministic matching, subject to applicability and negative-transfer review.
- EEP and CapabilityRuntime as implementation experiments/components to be audited and adapted.

### Retain as historical experiments; do not use as the primary design
- Experience prose/context injection as the main mechanism for improving Runtime.
- Model-declared inline strategy attribution as proof that Experience caused a better decision.
- Round 12 six-arm context-allocation results as evidence of the new architecture's effectiveness.

Round 12 results remain useful for documenting what was tested, where attribution broke, and why context injection did not establish the desired causal benefit. They must not be discarded or represented as proof of Experience-driven orchestration.

### Do not merge by default
Draft PRs in the old stack must be reviewed for dependency, tests, production-path integration and architectural fit. Merge only independently useful, validated foundations. Close or mark superseded only after their reusable changes and evidence have been accounted for. Preserve their branches and commit history.

## 10. First-phase acceptance criteria

1. A task with applicable Experience produces a structured, inspectable execution plan without asking an LLM to rediscover the known sequence.
2. The plan describes objectives, operations, ordering/dependencies, preconditions, outputs and verification for every required step.
3. Runtime owns and tracks plan execution and settlement.
4. Model calls are absent from steps that can be completed using existing Runtime logic and operations; when needed, calls are bounded by a step-specific contract.
5. Missing/changed conditions, negative transfer, failed operations and failed verification trigger safe fallback rather than blind replay.
6. A task without applicable Experience still has a safe full-agent fallback and can produce evidence for future Experience.
7. Matched experiments show no regression in correctness/strict completion and measure elapsed time/token improvements as Experience accumulates.

## 11. Immediate engineering sequence

1. Audit the existing PR stack and classify every change as preserve, adapt, supersede or reject.
2. Map existing Experience, fingerprint, EEP, CapabilityRuntime, AgentRuntime, tool loop and settlement code to the responsibility boundaries above.
3. Identify the smallest production path that can create a task-specific plan from mature Experience and execute/control it.
4. Refactor the plan contract so it represents work organization independently from tool schemas and low-level capability bindings.
5. Wire plan execution into the real AgentRuntime lifecycle, including Episode evidence and root settlement.
6. Build matched, progressively harder tasks and compare baseline full-agent with Experience-driven Runtime.
