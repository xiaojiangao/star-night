# Experience Module Acceptance Audit — 2026-12-27

**Audited commit:** `995e60163b36d55d9036b294a4f6871d89b87db9`  
**PR:** #33, `feat/experience-driven-runtime-v1-integrated`  
**PR state at audit:** Open, Draft, not merged  
**CI at audited commit:** Push and pull-request workflows both completed successfully.

## Executive conclusion

**The Experience module is not yet complete.** The repository contains substantial, tested implementations for evidence-backed learning, lifecycle checks, retrieval/applicability, WorkPlan compilation/execution, and workflow recovery. However, the architecture's end-to-end acceptance criteria are not all demonstrated by the current code/tests, and one lifecycle gate is explicitly incomplete: `validateCandidate()` reports `crossConditionValidation: not_performed` and `maturity: not_assessed`, while it can still promote a Candidate to Verified after three independent successful workflows.

Verified is production-retrievable (`ExperienceService.RETRIEVABLE_STATUSES = ['verified', 'accepted']`). Therefore, the missing cross-condition/maturity gate is not merely a reporting omission; it affects what knowledge may enter normal runtime retrieval.

## What is implemented and has automated coverage

| Area | Evidence in code/tests | Assessment |
|---|---|---|
| Episode capture/recovery | `experience-episode-recovery.js`, `experience-episode-recovery.test.mjs`; default and non-default project recovery, retry and idempotency work from prior commits | Implemented; CI covered |
| Root workflow settlement | `root-workflow-service.js`, `root-workflow-settlement.test.mjs`; learning readiness and positive-learning readiness are distinct | Implemented; CI covered |
| Evidence grounding | `experience-evidence.js`, `experience-learning.js`; evidence is constrained to Episode/workflow provenance and Claim type | Implemented; extensive tests |
| Claim learning/reconciliation | `experience-learning.js`; Claim support, contradiction, strategy execution receipts, risk evidence and revision-aware validation | Implemented; extensive tests |
| Candidate validation | `validateCandidate()`; per-Claim evidence, executed strategy steps, verification evidence and three independent successful workflow support | Partially complete; cross-condition/maturity gate absent |
| Lifecycle persistence | `experience-store.js`; Candidate/Verified/Accepted/Contested/Overturned transitions, version/event history and usage records | Persistence implemented; policy for Verified → Accepted still needs explicit acceptance ownership/evidence |
| Retrieval/applicability | `experience-service.js`; only Verified/Accepted are normally retrieved; production semantic review fails closed; Candidate/Contested/Overturned excluded | Implemented; covered by service/applicability tests |
| WorkPlan | `experience-work-plan.js`, `experience-work-plan-engine.js`, verifier and runtime adapter; structured steps, dependency order, preconditions, authorization, capability binding and evidence verification | Core implementation and focused tests exist |
| Learning Job reliability | `experience-learning-runner.js`, `job-service.js`; persisted jobs, atomic claim, retries, restart recovery, active-job exclusion, timeout signal propagation | Core implementation; latest timeout/cancellation changes CI-green |
| Cross-condition transfer | Transfer benchmarks and fixtures exist; negative-transfer and adaptation runs have been performed | Experimental evidence exists, but it is not wired as a promotion gate in `validateCandidate()` |
| End-to-end product acceptance | Architecture requires mature Experience → plan → Runtime execution/control → Root Workflow settlement → feedback/learning, plus matched baseline experiments | Not yet demonstrated as one complete acceptance suite |

## Specific gaps that prevent completion

### 1. Cross-condition validation is not a promotion gate

In `ExperienceLearning.validateCandidate()`, the returned assessment currently hardcodes:

- `crossConditionValidation: 'not_performed'`
- `maturity: 'not_assessed'`

The actual promotion checks require three independent successful workflow settlements and three supporting workflows per Claim. They do not prove that those workflows represent distinct task conditions or that the method transfers safely between them.

Because Verified experiences are retrievable by normal runtime paths, this gap must be closed before declaring the lifecycle gate complete. The next implementation should define an auditable condition signature, prove the required independent condition coverage, retain positive and negative transfer evidence, and prevent promotion when the condition gate is missing or fails. It must not infer condition diversity merely from distinct workflow IDs.

### 2. Verified → Accepted needs an explicit acceptance contract

The store supports the transition, but the audited learning path promotes Candidate to Verified and does not itself establish an explicit acceptance/review policy. Define who/what can accept, which evidence is required, and how later contradictions or negative transfer revoke eligibility. Do not silently auto-accept.

### 3. Runtime integration needs a single root-workflow acceptance proof

Focused tests cover plan compilation, dependency ordering, execution authorization, fail-closed behavior, step verification and adaptation checks. The remaining acceptance is to prove the real AgentRuntime path consumes the selected plan, records every step/usage/evidence correctly, settles the root workflow, and feeds the resulting Episode back into learning without a parallel or duplicate execution path.

### 4. Matched experiment acceptance remains outstanding

The architecture requires matched no-Experience baseline versus Experience-driven runs, with strict correctness/completion as a hard gate and time/tokens/model/tool calls measured. Existing transfer, adaptation and WorkPlan benchmarks are useful evidence, but do not by themselves establish the complete first-phase product hypothesis across task difficulty.

## Next engineering sequence

1. Implement a deterministic, auditable cross-condition evidence model and make it a hard Candidate → Verified gate. Add fixtures for three distinct conditions, three same-condition workflows, missing condition metadata, contradictory/negative transfer, and retry/idempotency.
2. Specify and test the explicit Verified → Accepted review contract, including invalidation after new contradictory evidence.
3. Add one end-to-end integration suite for mature Experience → plan → AgentRuntime execution → RootWorkflow settlement → Episode → reconciliation/validation.
4. Build the final matched experiment batch only after the above deterministic suite is green. Live model participation should be reserved for that milestone; it is not required for the current engineering work.

## CI record

At the audited commit `995e601`:

- Push workflow run `51989745729`: success.
- Pull-request workflow run `51989754070`: success.

This audit is a gap assessment, not a completion declaration.
