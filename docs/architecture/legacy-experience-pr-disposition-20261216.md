# Legacy Experience / Round 12 PR Disposition Audit

**Date:** 2026-12-16
**New architecture:** `feat/experience-driven-runtime-v1`
**Integration candidate:** PR #30, `integration/experience-foundation-v1`

This is an initial source/metadata audit, not a claim that every legacy change has passed line-by-line review. No legacy PR has been merged by this audit. PRs #10, #11, #13, #14, #19 and #28 have been closed with explicit supersession/history dispositions. Their branches and commits remain intact.

| PR | Scope | Disposition |
|---|---|---|
| #1-#3 | Initial Experience foundation / multi-Episode evidence | Already closed; preserve history. |
| #4 | Provider-backed Experience learning | Preserve; integration candidate in #30. |
| #5 | Runtime/tool execution and Episode/approval boundaries | Preserve; integration candidate in #30. |
| #6 | Root Workflow Settlement and learning package | Preserve; integration candidate in #30. |
| #7 | Root settlement hardening and learning follow-ups | Preserve; integration candidate in #30. |
| #8 | Evidence-gated quality and hybrid retrieval | Preserve selectively; provider-backed matching must not be mandatory for ordinary lookup. |
| #9 | DeepSeek acceptance follow-ups | Preserve selectively; integration candidate in #30. |
| #10 | Model-declared Experience adoption/execution | Closed as superseded; retain event semantics and historical evaluation. |
| #11 | Runtime inference from tool execution evidence | Closed as superseded as proof of Experience causality; retain observable execution evidence. |
| #12 | Experience / Capability parameter boundary | Preserve boundary; supersede the assumption that the model is the default strategy/tool chooser. |
| #13 | Inline model-declared decision attribution | Closed as historical experiment; not primary architecture. |
| #14 | Round 12 execution/readiness docs | Closed as historical evidence. |
| #15 | Local fingerprint matching | Preserve/adapt as candidate retrieval, not execution authorization. |
| #16 | Shadow matching and fingerprint persistence | Preserve/adapt diagnostics; shadow match is not a production plan decision. |
| #17 | Six-arm experiment harness | Preserve fixtures/measurement ideas; redesign treatment around Runtime-owned plans. |
| #18 | Experience-to-EEP and CapabilityRuntime | Preserve/adapt; key implementation source, but current EEP is tool/Capability-centric and not a general task plan. |
| #19 | Readiness report | Closed as historical evidence. |
| #20-#24 | Validation follow-ups | Already closed; preserve history. |
| #25 | Exact-match routing, provider preflight, repository task pack | Preserve selectively; reconcile routing with applicability/transfer checks. |
| #26-#27 | Six-arm readiness and runners/task pack | Preserve evidence and reusable test fixtures; do not merge wholesale. |
| #28 | Context allocation / semantic matching and 90-trial results | Closed as superseded; code/results remain on branch and in history. |
| #29 | Experience-driven Runtime v1 architecture | New architecture PR, based on the consolidated foundation candidate. |
| #30 | Consolidated Experience foundation | Draft integration candidate from #4-#9; exact-head CI and code review still required. |

## Findings

### Foundation PRs #4-#9

Their heads each have a completed successful Experience Foundation CI run. They form a stacked foundation: provider-backed learning, runtime/tool and approval boundaries, Episode evidence, Root Workflow Settlement, hardening, evidence-gated quality and DeepSeek acceptance fixes.

A consolidated review candidate was created as PR #30 against `m0a-runtime`, using the #9 head. The exact integration PR must still be reviewed and validated; individual stacked CI runs are not sufficient evidence to merge the consolidated 105-commit change.

### PRs #10-#12

The Experience / Capability / Tool separation remains valid: Experience can preserve evidence-backed strategy/tool choice but must not own concrete arguments, schemas or protocols. However, model-declared selection and model-led strategy choice are not the governing design for Runtime v1. The Runtime should consume Experience internally and decide model participation.

PRs #10 and #11 have been closed as superseded. PR #12 remains an open source candidate because its deterministic boundary enforcement is reusable; only its model-led orchestration assumption is rejected.

### PRs #13-#18

PRs #13 and #14 have been closed as historical experiments/docs. PRs #15-#18 remain open as source candidates, not approved integration changes.

These form the Round 12 implementation stack. Keep useful work, but do not merge wholesale:
- local fingerprints/FTS can provide provider-free candidate retrieval;
- EEP validation, CapabilityRuntime authorization, ToolRuntime delegation, approval and verification are useful building blocks;
- the six-arm harness and fixtures are useful historical measurement infrastructure.

Current EEP construction requires Experience steps to name Tools and resolve to Capabilities. The first-phase plan must also represent logical/research/analysis/decision steps and work dependencies even when no tool binding exists. Capability references should be optional bindings, not the plan's defining structure.

The inspected AgentRuntime accepts an externally supplied EEP and routes through shadow-match evidence; this is not yet the complete production flow of mature Experience retrieval -> applicability/difference checks -> task-specific plan -> Runtime-owned step control -> root settlement -> evidence-backed learning.

### PRs #25-#28

Provider preflight, exact served-model identity, repository task fixtures, independent verifiers and reproducibility controls are reusable. PR #28 was closed as superseded. Its commits and result artifacts were not deleted. PRs #25-#27 remain open for selective source/fixture review; they are not approved for wholesale merge.

## Integration policy

1. Review #30 as one exact integration head; do not merge #4-#9 individually in an order that leaves a confusing stack.
2. Preserve Experience schema, immutable Episodes/Claims/Evidence/Usage, project isolation, lifecycle, learning and Root Workflow Settlement where invariants remain valid.
3. Port Experience/Capability/Tool separation without retaining model-led strategy selection as the default.
4. Adapt EEP/CapabilityRuntime to a general Runtime-owned work plan, then wire it into the complete AgentRuntime and settlement lifecycle.
5. Do not use model-declared inline attribution as proof of Experience effectiveness.
6. Keep old branches and validation artifacts. Closing a PR never means deleting its branch or evidence.
7. Merge only independently useful changes that pass exact-head CI, integration review and the new architecture's acceptance criteria.

## Next actions

- Review PR #30's full diff and exact-head CI before merge.
- Extract the Experience/Capability boundary from #12 without adopting its model-led orchestration assumption.
- Audit EEP/CapabilityRuntime safety and full lifecycle: authorization, dependencies, step state, approval/resume, cancellation, failures, Episode and Root Workflow Settlement.
- Review #25-#27 for reusable preflight, fixtures, independent verification and metrics.
- Implement the smallest Runtime-owned plan path on the new branch before designing another broad benchmark.
