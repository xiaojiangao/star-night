# Legacy Experience / Round 12 PR Disposition Audit

**Date:** 2026-12-16
**New architecture branch:** `feat/experience-driven-runtime-v1`
**Purpose:** Preserve previous work while preventing the superseded context-injection design from silently becoming the new Runtime architecture.

This is an initial source/metadata audit. It is not a claim that every old PR has received a complete line-by-line security or regression review. No old PR other than #28 has been closed or merged by this audit.

## Disposition summary

| PR | Scope | Initial disposition | Reason / next action |
|---|---|---|---|
| #1-#3 | Initial Experience foundation and multi-Episode evidence | Already closed | Historical foundation commits remain in repository history. Do not recreate or discard. |
| #4 | Provider-backed Experience learning | Preserve; integration candidate | Core Episode-to-Candidate learning path. Experience Foundation CI passed on head. Review provider lifecycle and project scope before merge. |
| #5 | Runtime/tool execution and Experience boundaries | Preserve; integration candidate | Important execution/approval/episode boundaries. CI passed on head. Review together with #4. |
| #6 | Root Workflow Settlement and learning package | Preserve; integration candidate | Essential task-level settlement foundation. CI passed on head. Must remain the authoritative completion boundary. |
| #7 | Root settlement hardening and learning follow-ups | Preserve; integration candidate | Follow-up safety and settlement fixes. CI passed on head. Review with #6, not independently. |
| #8 | Evidence-gated quality and hybrid retrieval | Preserve selectively | Evidence/lifecycle/retrieval improvements are useful. Provider-backed semantic matching must not become mandatory for ordinary Experience lookup. CI passed on head. |
| #9 | DeepSeek acceptance follow-ups | Preserve selectively | Contains real evaluation findings and runtime fixes. CI passed on head. Review changes against current settlement and retrieval semantics. |
| #10 | Model-declared Experience adoption/execution tracking | Supersede as primary usage mechanism | Explicit model declaration is not proof that Experience caused Runtime's decision. Preserve audit events and historical experiments, but do not make model declaration a prerequisite for Runtime following Experience. No PR workflow run found for this head. |
| #11 | Runtime inference from tool execution evidence | Supersede as primary causality mechanism; retain evidence semantics | Tool-call correlation can describe observed execution, but must not be treated as proof that Experience improved planning. No PR workflow run found for this head. |
| #12 | Experience strategy / Capability parameter separation | Preserve boundary; rewrite surrounding orchestration principle | The prohibition on embedding tool arguments/schemas in Experience remains valid. Its statement that the model reasons about strategy and chooses tools is superseded. CI passed on head. |
| #13 | Inline decision attribution in normal model tool-call turn | Historical experiment; do not merge as the primary architecture | Directly relies on the model declaring that it used Experience. Retain code/results for comparison only. |
| #14 | Round 12 execution validation plan/readiness docs | Historical evidence | Useful audit record explaining the gap between context injection and Experience-driven execution. |
| #15 | Fingerprint matching in shadow mode | Preserve and adapt | Local, provider-free candidate matching is useful. It is not sufficient authorization to execute a plan; transfer differences and hard constraints still need Runtime-owned checks. |
| #16 | Runtime shadow integration and fingerprint persistence | Preserve and adapt | Useful integration and diagnostics, but shadow-only results must not be confused with production planning decisions. |
| #17 | Six-arm Round 12 experiment harness | Preserve and redesign | Harness and fixtures can be reused, but the experiment must compare baseline full-agent against Runtime-owned Experience planning/execution, not prompt/context treatments. |
| #18 | Experience-to-EEP compilation and CapabilityRuntime | Preserve and adapt; key implementation source | Contains EEP builder, CapabilityRuntime, execution router and AgentRuntime integration. Current EEP is tool/Capability-centric and is not yet a general task work plan; the production Experience→plan→Runtime lifecycle is incomplete. |
| #19 | Round 12 implementation-stack readiness report | Historical evidence | Retain its blockers and implementation checkpoint. Do not treat readiness as proof of product value. |
| #20-#24 | Round 12 validation follow-ups | Already closed | Preserve their validation history. Reopen only if a specific reusable fix is needed. |
| #25 | Exact-match routing, provider preflight and repository task pack | Preserve selectively; audit before porting | Provider identity/preflight and task-pack ideas are reusable. Exact-match routing must be reconciled with the new applicability/transfer contract. |
| #26-#27 | Six-arm readiness and experiment runner/task pack | Preserve experiment evidence; redesign harness | Large test/evaluation stack. Do not merge wholesale into production. Reuse fixtures, independent verifiers, provider preflight and reproducibility controls after review. |
| #28 | Context allocation / semantic matching fixes and 90-trial results | Closed as superseded | The code and results remain on the branch. Context injection is no longer the primary architecture. No commits or evidence were deleted. |
| #29 | Experience-driven Runtime v1 architecture | New architecture PR | Draft architecture baseline on the new branch. |

## Important source findings

### 1. Existing EEP is useful but narrower than the first-phase goal

The current `buildExperienceExecutionPlan()` translates Experience strategy steps that each name a Tool into a Capability binding. It requires verification and risk descriptions, and the compiled plan names available Capability IDs.

The current `CapabilityRuntime` provides valuable safety boundaries: host plan authorization, project-scope checks, dependency checks, approval, ToolRuntime delegation and Capability-owned verification.

However, the first-phase StarNight plan must describe work organization independently of whether every step already has a Capability binding. It must represent logical/research/analysis/decision steps, inputs, outputs, ordering and verification. Capability references should be optional execution bindings, not the definition of the plan itself.

### 2. Existing production integration is incomplete

The inspected `AgentRuntime` accepts an externally supplied `experienceExecutionPlan`. Its deterministic/hybrid route depends on shadow-match evidence and high match thresholds. This is a useful execution slice, but it does not yet demonstrate the full desired flow:

mature Experience retrieval -> applicability and difference analysis -> task-specific plan generation -> Runtime-owned step control -> root settlement -> evidence-backed learning.

That end-to-end path is the main implementation gap.

### 3. Local matching is a foundation, not the whole Experience Engine

The provider-free fingerprint matcher and FTS candidate retrieval are useful because they avoid asking a model to rediscover known Experience. But a score or fingerprint overlap cannot alone authorize reuse. The Runtime must check hard constraints, preconditions, excluded conditions, source/target differences, freshness, evidence quality and negative transfer.

### 4. Round 12 remains valuable historical evidence

The six-arm runs, DeepSeek preflight, repository task pack, independent verifiers, token/time/tool-call metrics and failure analyses should be retained. They answer useful questions about the previous design and its measurement gaps. They do not establish the effectiveness of the new Runtime-owned planning model.

## Integration policy

1. Do not merge stacked PRs #4-#12 merely because their individual CI runs pass. Review and integrate in dependency order, with a green test result on the exact final integration head.
2. Preserve Experience schema, immutable evidence, lifecycle, project boundaries, learning and root settlement wherever their invariants remain valid.
3. Port the Experience/Capability/Tool separation while removing the old assumption that the model is the default consumer of Experience.
4. Reuse EEP/CapabilityRuntime only after broadening the plan contract beyond mandatory Tool/Capability steps and wiring it through the actual AgentRuntime lifecycle.
5. Keep model-declared inline attribution out of the new architecture's proof of Experience usage/effectiveness.
6. Keep all old branches and experiment artifacts. Closing a PR does not mean deleting its branch or evidence.
7. Merge only changes that are independently useful, tested on the exact integration base, and consistent with Experience-driven Runtime v1.

## Next audit actions

- Compare the complete PR #4-#9 source changes against the current parent and identify the minimal foundation merge sequence.
- Extract the Experience/Capability boundary from #12 without inheriting model-led strategy selection as the governing principle.
- Audit the full EEP/CapabilityRuntime execution path and tests in #18, including authorization, step state, approval/resume, cancellation, failures and Root Workflow Settlement.
- Review #25-#27 for reusable provider preflight, task fixtures, independent verification and metrics.
- Produce a minimal migration plan before merging any remaining legacy PRs.
