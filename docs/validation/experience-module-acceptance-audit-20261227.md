# Experience Module Acceptance Audit — 2026-12-27

**Initial audited commit:** `995e60163b36d55d9036b294a4f6871d89b87db9`  
**Follow-up implementation head:** `35362b9982b1bcb6ac48d7aa161bf04514586845`  
**PR:** #33, `feat/experience-driven-runtime-v1-integrated`  
**PR state at audit:** Open, Draft, not merged  
**CI at audited commit:** Push and pull-request workflows both completed successfully.

## Executive conclusion

**The Experience module is not yet fully accepted, but the lifecycle gates and deterministic production-path integration are now covered by CI.** Candidate → Verified requires three independent successful workflows and, for every Claim, positive evidence from at least three distinct condition profiles. Verified → Accepted requires an explicit, version-bound review. A full deterministic mature-Experience → WorkPlan → AgentRuntime → Root Workflow → Episode → reconciliation/validation test now passes. The only remaining milestone is the matched real-model experiment batch.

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
| End-to-end product acceptance | `agent-runtime-work-plan.test.mjs` now exercises real Experience retrieval, ToolRuntime-backed WorkPlan execution, Root Workflow settlement, immutable Episode capture, reconciliation and cross-condition validation | Deterministic production-path suite implemented and CI-green; matched real-model experiment remains outstanding |

## Specific gaps that prevent completion

### 1. Cross-condition validation — implemented

The promotion gate now reads a structured `conditionProfile` from each immutable Root Workflow Settlement package. Profiles require schema version, taxonomy and at least two normalized dimensions. Canonical fingerprints are deterministic; the taxonomy and dimension-key shape must remain consistent across the supporting workflows.

The gate counts distinct profiles **per Claim**, not merely across all Episodes attached to an Experience. A Claim needs three distinct successful workflow conditions as well as three independent workflow supports. Missing or malformed profiles, repeated conditions, inconsistent profile shapes, and misattributed Claim evidence fail closed.

The host-declared profile is persisted in Root Workflow metadata, copied into the immutable Episode snapshot, and bound into the Settlement package. The five incident fixtures represent three semantic condition classes: incompatible schema write contracts, signing-key rotation, and backward-compatible schema evolution. Equivalent billing/payment/fulfillment write-contract cases share one profile rather than inflating condition diversity.

Deterministic tests cover the positive three-condition case, repeated-condition rejection, missing metadata, and evidence ownership. The live DeepSeek benchmark now supplies the structured profiles from its trusted fixture host; no new live run has been requested yet.

### 2. Verified → Accepted — explicit review contract implemented

`ExperienceStore.accept()` is now the only supported acceptance path. It requires a non-system reviewer identity, a non-empty rationale, evidence references grounded in the current Claim version, and an exact expected version to prevent stale-review races. The append-only acceptance event records reviewer identity, rationale, evidence references and the version reviewed. Direct `setStatus(..., 'accepted')` without the review contract is rejected.

Unresolved contradictions block acceptance. Later contradictory evidence continues to move Verified or Accepted Experiences to Contested through the existing reconciliation path. No learning job or automatic validation path silently accepts an Experience.

### 3. Runtime integration — deterministic end-to-end proof implemented

A new integration test uses the real ExperienceStore, ExperienceService, ExperienceWorkPlanEngine, WorkPlanRuntime, ToolRuntime, AgentRuntime, RootWorkflowService, EpisodeRecorder and ExperienceLearning. It seeds three independent condition profiles, retrieves a mature Experience through normal FTS retrieval, executes its WorkPlan through real read-only ToolRuntime calls, verifies each step, settles the actual Root Workflow, captures the immutable Episode, reconciles its tool-call evidence, and validates the four-condition support set.

The test asserts zero model calls during deterministic execution, successful ToolRuntime receipts, the same condition profile in Episode and Settlement, and per-Claim support across four distinct conditions. This closes the previously missing single-path deterministic integration proof.

### 4. Matched experiment acceptance remains outstanding

The architecture requires matched no-Experience baseline versus Experience-driven runs, with strict correctness/completion as a hard gate and time/tokens/model/tool calls measured. Existing transfer, adaptation and WorkPlan benchmarks are useful evidence, but do not by themselves establish the complete first-phase product hypothesis across task difficulty.

## Remaining acceptance sequence

1. Run the final matched no-Experience baseline versus Experience-driven experiment batch, plus the cross-condition learning/promotion benchmark with the new persisted condition profiles. Deterministic suites are green; this is the only remaining milestone that needs the user's local DeepSeek credential and a real model run. Correctness/completion remains a hard gate; latency, token usage, model calls and tool calls are measured separately.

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


## End-to-end integration and CI — 2026-12-27

- End-to-end integration head: `fbc62ff1eddeaf5bc849279d6b6f7a72a34b1d6c`.
- The new production-path integration test passed: real ToolRuntime-backed WorkPlan execution, Root Workflow settlement, immutable Episode capture, reconciliation and four-condition Claim validation.
- Push workflow run `52116345004`: success.
- Pull-request workflow run `52116350562`: success.
- Experience Foundation suite: 337 tests, 335 passed, 0 failed, 2 skipped.
- Experience-driven WorkPlan suite: 52/52 passed.
- Production WorkPlan integration: 15/15 passed.
- Workspace file-search semantics: 1/1 passed.
- Safe-storage fallback: 6/6 passed.
- Experience transfer fixtures and benchmark tests: 22/22 passed.
- The matched real-model benchmark and fresh cross-condition learning/promotion run have not yet been executed at this implementation head.


## Final live acceptance batch prepared — 2026-12-27

The deterministic work is complete for this milestone. A one-shot local launcher is available:

- Launcher: `scripts/launch-experience-module-final-acceptance-safe-storage.cjs`.
- npm command: `npm run experience:acceptance:deepseek:safe-storage`.
- It decrypts the existing DeepSeek credential through StarNight Electron safeStorage once, never prints or writes the plaintext key, and runs both benchmarks sequentially.
- Preflight requires the integrated branch, a clean working tree, and the exact expected HEAD supplied by `STARTNIGHT_EXPERIENCE_ACCEPTANCE_EXPECTED_HEAD`.
- First arm: matched C0 full-AgentRuntime versus E1 Experience WorkPlan benchmark, 10 curated tasks across D1–D5 and two task families; default repeats = 1.
- Second arm: five cross-condition source Episodes plus five production learning Workflows; condition profiles are persisted on source and learning Episodes/Settlements; each Claim must have support from at least three distinct condition profiles. The benchmark also runs positive reuse and negative-transfer checks, plus one-repeat adaptation and negative-transfer categories.
- Defaults: `deepseek-flash`, WorkPlan repeats 1, extraction repeats 5, learning-loop repeats 5, transfer repeats 1, categories `adapt_transfer,negative_transfer_trap`.
- The first benchmark must pass before the second starts. Both JSON reports are preserved under `docs/validation`; the launcher does not clean, overwrite or auto-commit them.
- The new launcher is syntax-checked by Experience Foundation CI.

PowerShell invocation after syncing to the exact final PR head:

```powershell
$env:STARTNIGHT_EXPERIENCE_ACCEPTANCE_EXPECTED_HEAD = '<exact HEAD from the final handoff>'
npm run experience:acceptance:deepseek:safe-storage
```

At code head `35362b9`, Push workflow run `52117163212` and PR workflow run `52117168245` both succeeded. Experience Foundation: 337 tests (335 passed, 0 failed, 2 skipped); WorkPlan: 52/52; production WorkPlan integration: 15/15; workspace search: 1/1; safe-storage fallback: 6/6; transfer fixtures: 22/22. The only remaining user action is this one real-model acceptance batch.

## Live acceptance result and harness correction (2026-12-27)

- User-run final batch on code head `cfce5e46342fae0c320e58c1110cf0b1a92b6fe3`, using `deepseek-flash`; the report and terminal output are preserved in commit `29a8020dfa916d485bf16d7f08ef47146dd164c6`.
- Matched WorkPlan benchmark: **10/10 C0 and 10/10 E1 passed**. E1 median latency was approximately 54 ms versus 2,822 ms for C0; E1 made zero model calls and used zero model tokens. Token savings increased from approximately 4,050 at D1 to 22,315 at D5. This supports the WorkPlan execution/verification hypothesis for the tested manifest-known task families.
- Controlled transfer benchmark: C0/E4/E5 each passed **6/6**; E4/E5 decision accuracy was 1.0, with three positive adaptations and three negative-transfer rejections. This validates those transfer arms for the tested fixtures.
- Automatic production learning: **not accepted**. Five learning Workflows produced learning results and a Candidate, but final cross-condition validation threw `sourceEpisodes is not defined`. The report's zero condition counts are therefore invalid diagnostics, not evidence that the promotion gate failed or passed. The process also incorrectly exited zero after persisting an `automaticLearningLoop.ok=false` report.
- Corrected in follow-up commits `c36bddc`, `c78f67b`, and `a0ecc40`: the source Episode collection now lives in the enclosing `main()` scope and is shared with production-loop cross-condition validation; a failed automatic-learning loop now sets a non-zero process exit code after its JSON report is written; a regression test checks both contracts and is included in Experience Foundation CI.
- **No second live model run has been performed.** The WorkPlan and transfer results remain valid for their respective arms. Cross-condition candidate promotion and the complete automatic-learning loop remain pending a fresh run after deterministic CI passes.
- PR #33 remains Open and Draft; no merge was performed.

### Condition-profile provenance defect found during report review

- The original report exposed a second independent harness defect: `createIncidentRecoveryCrossConditionFixtures()` declared three semantic profiles in its scenario table but omitted `conditionProfile` from each returned fixture. Consequently both source and production-loop settlements received `undefined`, and the report serialized the persisted profile as `null`.
- The seed assertion compared two nullable fingerprints. Since `conditionProfileKey(null)` returned `null`, the comparison `null === null` incorrectly marked the missing profile as persisted. The loop's diagnostic flag had the same weakness.
- Fixed in `b26a62e`: fixture construction now carries the host-declared profile into each fixture. Fixed in `012f09e`: profile fingerprints reject empty taxonomy/dimensions and non-string/blank dimension values; both source and production-loop paths require a valid expected profile, a valid persisted profile, and exact fingerprint equality. Production-loop settlement fails immediately if provenance is absent or altered.
- Regression coverage in `c83f084` asserts every fixture carries a valid profile and that the five incidents represent exactly three semantic profiles. `ca875bc` extends the harness contract test to guard fail-closed source and production profile checks.
- These changes supersede the earlier statement that only the block-scope error needed correction. The first live run did **not** establish profile persistence; its `conditionProfilePersisted=true` flags were false positives.
- No live model run has been repeated. Wait for deterministic CI on the corrected fixture + provenance path before asking for another local DeepSeek run.

### Corrected harness deterministic CI and per-Claim result review

- Corrected code head: `2b530fc2ac00cb7ccf4095fb0790630624e200a4`.
- Experience Foundation push run [#52130859728](https://github.com/xiaojiangao/star-night/actions/runs/52130859728): **success**.
- Experience Foundation PR run [#52130864517](https://github.com/xiaojiangao/star-night/actions/runs/52130864517): **success**.
- The transfer fixture/harness CI command completed **25/25 tests, 0 failed, 0 skipped**. This includes the new fixture-profile, source Episode scope, non-zero failure exit and fail-closed profile provenance contracts.
- Review of the preserved first live report also found a separate learning-quality boundary: of the four Claims on the Candidate, two had evidence from five workflows, while one verification Claim and one replay-strategy Claim each had support from only one workflow. The latter two cannot satisfy the unchanged three-distinct-condition requirement. The replay claim is not demonstrated by the read-only seed executions; the verification claim lacks independent verification receipts on the later manually settled Episodes.
- Therefore the original run's missing profiles prevented a valid cross-condition count, and the per-Claim support distribution independently indicates that this Candidate should remain Candidate unless future evidence supports or properly scopes those Claims. Do not weaken the promotion gate or report this Candidate as Verified.
- No second DeepSeek run is justified yet: the corrected metadata path is CI-green, but the preserved model output already shows unresolved Claim-level support. The next engineering task is to improve extraction/reconciliation so unsupported episode-specific claims do not contaminate a cross-condition reusable Experience, while preserving them as evidence or separate Candidates where appropriate. Only after deterministic tests cover that behavior should another model run be requested.

### Learning benchmark evidence-quality corrections

- The production learning loop previously used `settlementMode: 'manual'`, so its immutable Episode snapshot had no `work_verification:<agentRunId>` reference. The benchmark then wrote an independent verification result only into the later Root Workflow settlement metadata. Because Episode evidence is immutable and `episodeEvidenceMap` requires the verification reference to be present in the Episode-backed settlement package, later Claims could not cite the independent verification receipt.
- The production loop now lets AgentRuntime capture its preliminary technical-verification reference when the Episode is first recorded. The generic read-only delivery verifier may still leave the preliminary settlement unverified; the benchmark does **not** treat that as success. Only after its independent file/answer assessment passes does it create the positive Root Workflow settlement. The harness asserts the immutable Episode contains the verification reference before that positive settlement.
- The five cross-condition tasks now remain explicitly read-only and request only diagnosis/branch selection, not replay/deployment/rollback execution. Task-specific paths, markers and acceptance phrases are explicitly labelled as local report requirements, not reusable Experience Claims. The fixture runbooks no longer ask the model to infer an executed replay strategy from read-only evidence. This addresses the first run's one-workflow replay Claim without weakening evidence or promotion gates.
- Corrected head `941d3e63dfdc53442a9d23bd9fd80f0efb8cce85`: push CI [#52131703410](https://github.com/xiaojiangao/star-night/actions/runs/52131703410) and PR CI [#52131710770](https://github.com/xiaojiangao/star-night/actions/runs/52131710770) both **success**. Transfer fixtures/harness suite: **26/26 passed**, including the new read-only task-scope and verification-receipt contracts.
- No second DeepSeek run has been performed. The remaining model-dependent check is whether the revised task scope + captured verification receipts allow the reusable Claims to be supported across all three semantic condition profiles. The narrow replay Claim must not be promoted without actual execution evidence.

### Focused learning-only rerun prepared

- Added `STARTNIGHT_SKIP_TRANSFER_ARMS=true` to the transfer benchmark. It skips the already-passed C0/E4/E5 transfer comparison while preserving the source Experience setup, five cross-condition source Episode extractions, five production learning Workflows, Claim reconciliation, policy audit and final promotion validation.
- The existing `experience:transfer:deepseek:safe-storage` launcher already passes caller environment variables to the child process and decrypts the credential through Electron safeStorage. No new credential handling or API-key input is required.
- Corrected head `d7d4a52ee5b2aa57f5fbb18b203f1a80e514f622`: push CI [#52131986405](https://github.com/xiaojiangao/star-night/actions/runs/52131986405) and PR CI [#52131991516](https://github.com/xiaojiangao/star-night/actions/runs/52131991516) both **success**. Transfer fixture/harness suite: **27/27 passed**.
- The next live run, if authorized by the user, should use `STARTNIGHT_SKIP_TRANSFER_ARMS=true` and the existing safe-storage transfer launcher. It does not rerun WorkPlan or the already-validated transfer arms.
