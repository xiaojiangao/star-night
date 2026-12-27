# Experience Module Acceptance Audit — 2026-12-27

**Initial audited commit:** `995e60163b36d55d9036b294a4f6871d89b87db9`  
**Follow-up implementation head:** `81f3fb54734a776f5fd44f2ed9b9a75904eb1e85`  
**PR:** #33, `feat/experience-driven-runtime-v1-integrated`  
**PR state at audit:** Open, Draft, not merged  
**CI at audited commit:** Push and pull-request workflows both completed successfully.

## Executive conclusion

**The Experience module is not yet complete, but both audited lifecycle gaps have now been closed in code and deterministic CI.** Candidate → Verified requires three independent successful workflows and, for every Claim, positive evidence from at least three distinct condition profiles. Verified → Accepted requires an explicit, version-bound review. The remaining acceptance work is the single full production-path integration suite and the matched baseline experiment.

Verified remains production-retrievable (`ExperienceService.RETRIEVABLE_STATUSES = ['verified', 'accepted']`), so these gates are enforced before knowledge enters normal retrieval.

## What is implemented and has automated coverage

| Area | Evidence in code/tests | Assessment |
|---|---|---|
| Episode capture/recovery | `experience-episode-recovery.js`, `experience-episode-recovery.test.mjs`; default and non-default project recovery, retry and idempotency work from prior commits | Implemented; CI covered |
| Root workflow settlement | `root-workflow-service.js`, `root-workflow-settlement.test.mjs`; learning readiness and positive-learning readiness are distinct | Implemented; CI covered |
| Evidence grounding | `experience-evidence.js`, `experience-learning.js`; evidence is constrained to Episode/workflow provenance and Claim type | Implemented; extensive tests |
| Claim learning/reconciliation | `experience-learning.js`; Claim support, contradiction, strategy execution receipts, risk evidence and revision-aware validation | Implemented; extensive tests |
| Candidate validation | `validateCandidate()`; per-Claim evidence, executed strategy steps, verification evidence, three independent workflows, and three distinct condition profiles per Claim | Implemented; fail-closed cross-condition gate and diagnostics covered by CI |
| Lifecycle persistence | `experience-store.js`; Candidate/Verified/Accepted/Contested/Overturned transitions, version/event history and usage records | Implemented; `accept()` requires reviewer, rationale, grounded Claim evidence and current version; contradictions still contest Accepted |
| Retrieval/applicability | `experience-service.js`; only Verified/Accepted are normally retrieved; production semantic review fails closed; Candidate/Contested/Overturned excluded | Implemented; covered by service/applicability tests |
| WorkPlan | `experience-work-plan.js`, `experience-work-plan-engine.js`, verifier and runtime adapter; structured steps, dependency order, preconditions, authorization, capability binding and evidence verification | Core implementation and focused tests exist |
| Learning Job reliability | `experience-learning-runner.js`, `job-service.js`; persisted jobs, atomic claim, retries, restart recovery, active-job exclusion, timeout signal propagation | Core implementation; latest timeout/cancellation changes CI-green |
| Cross-condition transfer | Structured condition profiles are stored on Root Workflow metadata, copied into immutable Episode snapshots and Settlement packages, then fingerprinted during validation | Implemented as a promotion gate; three incident condition classes are represented by five fixtures |
| End-to-end product acceptance | Architecture requires mature Experience → plan → Runtime execution/control → Root Workflow settlement → feedback/learning, plus matched baseline experiments | Not yet demonstrated as one complete acceptance suite |

## Specific gaps that prevent completion

### 1. Cross-condition validation — implemented

The promotion gate now reads a structured `conditionProfile` from each immutable Root Workflow Settlement package. Profiles require schema version, taxonomy and at least two normalized dimensions. Canonical fingerprints are deterministic; the taxonomy and dimension-key shape must remain consistent across the supporting workflows.

The gate counts distinct profiles **per Claim**, not merely across all Episodes attached to an Experience. A Claim needs three distinct successful workflow conditions as well as three independent workflow supports. Missing or malformed profiles, repeated conditions, inconsistent profile shapes, and misattributed Claim evidence fail closed.

The host-declared profile is persisted in Root Workflow metadata, copied into the immutable Episode snapshot, and bound into the Settlement package. The five incident fixtures represent three semantic condition classes: incompatible schema write contracts, signing-key rotation, and backward-compatible schema evolution. Equivalent billing/payment/fulfillment write-contract cases share one profile rather than inflating condition diversity.

Deterministic tests cover the positive three-condition case, repeated-condition rejection, missing metadata, and evidence ownership. The live DeepSeek benchmark now supplies the structured profiles from its trusted fixture host; no new live run has been requested yet.

### 2. Verified → Accepted — explicit review contract implemented

`ExperienceStore.accept()` is now the only supported acceptance path. It requires a non-system reviewer identity, a non-empty rationale, evidence references grounded in the current Claim version, and an exact expected version to prevent stale-review races. The append-only acceptance event records reviewer identity, rationale, evidence references and the version reviewed. Direct `setStatus(..., 'accepted')` without the review contract is rejected.

Unresolved contradictions block acceptance. Later contradictory evidence continues to move Verified or Accepted Experiences to Contested through the existing reconciliation path. No learning job or automatic validation path silently accepts an Experience.

### 3. Runtime integration needs a single root-workflow acceptance proof

Focused tests cover plan compilation, dependency ordering, execution authorization, fail-closed behavior, step verification and adaptation checks. The remaining acceptance is to prove the real AgentRuntime path consumes the selected plan, records every step/usage/evidence correctly, settles the root workflow, and feeds the resulting Episode back into learning without a parallel or duplicate execution path.

### 4. Matched experiment acceptance remains outstanding

The architecture requires matched no-Experience baseline versus Experience-driven runs, with strict correctness/completion as a hard gate and time/tokens/model/tool calls measured. Existing transfer, adaptation and WorkPlan benchmarks are useful evidence, but do not by themselves establish the complete first-phase product hypothesis across task difficulty.

## Remaining acceptance sequence

1. Add one full production-path integration suite for mature Experience → WorkPlan selection → AgentRuntime execution → Root Workflow settlement → immutable Episode → learning reconciliation/validation. Existing focused tests cover the component contracts, but this complete chain has not yet been demonstrated in one deterministic acceptance test.
2. Run the final matched no-Experience baseline versus Experience-driven experiment batch only after the end-to-end suite is green. Correctness/completion remains a hard gate; latency, token usage, model calls and tool calls are measured separately. This is the next point where live model participation may be required.

## CI record

At the audited commit `995e601`:

- Push workflow run `51989745729`: success.
- Pull-request workflow run `51989754070`: success.

This audit is a gap assessment, not a completion declaration.


## Follow-up implementation and CI — 2026-12-27

- Follow-up head: `81f3fb54734a776f5fd44f2ed9b9a75904eb1e85`.
- Cross-condition promotion gate, condition-profile provenance through Episode/Settlement, and explicit Verified → Accepted review contract are implemented.
- Push workflow run `52115446230`: success.
- Pull-request workflow run `52115451622`: success.
- Experience Foundation suite: 334 passed, 0 failed, 2 skipped.
- WorkPlan suite: 51/51 passed.
- Production WorkPlan integration: 15/15 passed.
- Workspace file-search semantics: 1/1 passed.
- Safe-storage fallback: 6/6 passed.
- Transfer fixtures and benchmark tests: 22/22 passed.
- This does not yet close the single end-to-end acceptance suite or matched baseline experiment.
