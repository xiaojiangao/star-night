# Round 12 Readiness Audit — 2026-12-16

**Audited branch:** `feat/round12-experience-driven-execution`  
**Audited head before this report:** `d6d6d8667702ea1fecec90d27ea0c5ced2f5d55b`  
**Decision:** **NOT READY for the live Round 12 experiment.**  
**Scope:** Static source inspection through GitHub; no local checkout, runtime execution, or test suite execution was performed for this audit.

## Executive finding

The current implementation is still an Experience-to-model-context pipeline, not an Experience-driven execution runtime.

The existing code has meaningful groundwork:
- Experience learning strips Capability-owned argument/schema fields from extracted strategy objects.
- Actual redacted tool-call arguments remain in Episode evidence.
- Mature Experience retrieval is project-scoped and uses FTS5 candidate search.
- The Runtime has a real model/tool loop, approval checkpoints, execution audit, and post-run learning.

However, the critical Round 12 capabilities do not yet exist in the inspected production path:
- no shared multi-dimensional Experience Fingerprint contract or local applicability engine;
- production semantic matching calls a model provider;
- no Runtime-owned Experience Execution Plan (EEP);
- no first-class Capability execution/binding layer between Experience strategy and Tool schema;
- no mode router that can execute a verified strategy without a model call;
- no Round 12 fixture/harness for local-match shadow, zero-model deterministic execution, hybrid execution, and Capability-only controls.

Therefore the live experiment would currently test a design that the Runtime cannot execute. Do not start it yet.

## Gate-by-gate status

| Gate | Status | Evidence / gap |
|---|---|---|
| A — Architecture and schema | **Partial / fail** | Experience/Capability parameter stripping exists in `src/core/experience-learning.js`; however, EEP and Fingerprint contracts are documentation-only and not represented in production code. |
| B — Runtime safety and execution | **Fail** | `src/core/agent-tool-loop.js` still runs the normal provider tool-turn loop. No host-owned EEP runner or execution-mode router was found. |
| C — Deterministic test suite | **Fail** | Existing tests cover Experience extraction, retrieval, tool loop, approval and workflow settlement; no tests for fingerprint matching, EEP validation/execution, mode routing, or zero-model task completion were found in the inspected PR change set. |
| D — Experiment harness and fixtures | **Fail** | Round 11's harness compares no-context vs manually injected prose Experience. It does not exercise local matching, deterministic Experience execution, hybrid routing, or Capability-only controls. |
| E — Credentials and live provider | **Partial / not revalidated** | Round 11 used the production DeepSeek path and recorded `deepseek-flash` for every response despite configuring `deepseek-chat`. Round 12 must assert actual served model identity per response and must not silently substitute models. No Round 12 credential preflight was run. |

## Source observations

### 1. Current Experience retrieval is not local-only

In `src/core/experience-service.js`:

- `searchExperiences()` uses project-scoped FTS5 lexical retrieval.
- `prepareForTask()` calls `createExperienceModelAdapter(...).matchExperiences()` when candidates exist.
- If a provider is unavailable, it returns an empty context with `semantic_matcher_unavailable`.
- The selected Experience records are assembled into a prose context block.

In `src/core/experience-model-adapter.js`, `matchExperiences()` constructs a model prompt and calls the provider's JSON generation path.

This is a direct blocker for Q1: current production applicability judgment is provider-backed, not local.

### 2. Experience is still presented as model context

In `src/core/experience-context.js`, `assembleExperienceContext()` converts Experience rows into text fields such as background, guidance, warnings, verification and retrieval reason. It does not emit a validated EEP.

This is the existing context-injection approach that Round 11 failed to show a product-level benefit for. Round 12 must not simply increase this prompt block.

### 3. Capability parameter boundary has useful groundwork

In `src/core/experience-learning.js`:

- `CAPABILITY_OWNED_FIELDS` includes tool arguments, args, params, parameter/input schemas, and argument/parameter mapping fields.
- `stripCapabilityFields()` recursively removes those fields from candidate strategies.
- `groundStrategyToolChoices()` retains a tool choice only when supported by a real Episode tool-call evidence reference.

This supports the accepted Experience/Capability boundary, but does not implement a Capability subsystem or parameter binder.

### 4. The execution path remains model-led

In `src/core/agent-tool-loop.js`, `runToolLoop()` accepts an `experienceContext`, formats the context for the model conversation, and continues through the provider tool-turn adapter. It also contains usage-attribution/checkpoint handling. No EEP runner or zero-model execution mode was found in the inspected path.

A tool choice observed in a model-generated tool call is not equivalent to Runtime executing a strategy selected by Experience. Round 12 requires the latter.

## Required implementation sequence before live experiment

1. **Implement deterministic local matching**
   - define the versioned fingerprint schema and deterministic feature extraction;
   - add local candidate recall and explicit hard-constraint/exclusion checks;
   - expose match decisions and trace data without a hosted model call;
   - test exact, similar, changed-condition, negative-transfer, stale and conflicting cases.

2. **Implement Experience Execution Plan validation**
   - define a strict EEP schema with no argument/schema/template fields;
   - require versioned Experience and Claim/Evidence references;
   - validate preconditions, dependencies, required Capability IDs, approval/risk policy, postconditions and fallback.

3. **Implement Runtime-owned Capability binding and execution**
   - map EEP steps to registered Capability/Tool definitions;
   - resolve arguments from authorized task/project evidence;
   - validate against the actual Tool schema;
   - execute through the existing ToolRuntime and approval path;
   - independently verify postconditions and persist trace evidence.

4. **Implement execution-mode routing**
   - deterministic Experience path with a hard zero-model-call invariant;
   - hybrid path with explicit, bounded model subtask requests;
   - normal exploration fallback when Experience is absent or not applicable.

5. **Add deterministic and integration tests**
   - prove that no model/provider call occurs in Mode A;
   - prove that model calls in Mode B are bounded and measured;
   - prove that stale, conflicting, rejected or out-of-scope Experience cannot trigger side effects;
   - prove approval, idempotency, failure and verification behavior.

6. **Build the Round 12 harness**
   - matched resettable fixtures and pre-labelled gold Experience applicability;
   - C0/C1/T1/T2/T3 arms plus Capability-only controls;
   - independent file/state acceptance;
   - actual provider model identity and input/output token accounting;
   - raw evidence and replay manifest.

7. **Run CI and a provider preflight on the exact candidate commit**, then rerun the gate checklist. Only then notify the user that Round 12 is ready.

## Important interpretation

Do not merge PR #11/#12/#13 to unblock this work. PR #14 is a Draft documentation baseline stacked on PR #13. The implementation should be developed as a separate, reviewable follow-up stacked on PR #14, and the existing failed experiment findings must remain visible.

The next milestone is **implementation readiness**, not a new DeepSeek score. The user should only be asked to participate once all gates are green and the experiment can run without hidden fallbacks or missing evidence.
