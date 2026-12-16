# Round 12 Readiness Audit — 2026-12-16 (implementation checkpoint)

**Current implementation branch:** feat/round12-readiness-evidence  
**Implementation stack:** PR #18 → PR #17 → PR #16 → PR #15 → PR #14 → PR #13  
**Decision:** **NOT READY for live Round 12.**  
**Validation boundary:** GitHub source inspection and GitHub Actions only. This environment cannot clone the repository (network DNS unavailable); no local test or live Runtime execution is claimed.

## Executive finding

The implementation has moved beyond the Round 11 prose-context approach. The current stack now contains executable building blocks for:

- versioned, multi-facet Experience Fingerprints and deterministic local matching;
- fingerprint persistence and deterministic derivation from structured Experience fields;
- a project-scoped, provider-free shadow matcher exposed through ExperienceService and optional AgentRuntime metadata;
- declarative EEP validation and compilation from evidence-grounded Experience Tool choices;
- a Capability binding/execution bridge that delegates every operation to the existing ToolRuntime;
- deterministic and bounded-hybrid execution accounting;
- a six-arm Round 12 harness with independent verifier evidence and labelled synthetic D1-D5 fixtures.

These are implementation slices, not proof that the product can yet run a valid experiment end-to-end. The live experiment remains blocked.

## Gate-by-gate status

| Gate | Status | Current evidence | Remaining blocker |
|---|---|---|---|
| A — Architecture and schema | **Partial** | Fingerprint schema, immutable persistence, recursive Capability-field rejection, EEP contract, Experience Tool → Capability mapping, project isolation. | Need end-to-end production Experience→Fingerprint→EEP flow on real learned Episodes, including complete evidence/version provenance and schema migration/compatibility review. |
| B — Runtime safety and execution | **Partial** | Local shadow matching has zero provider calls/usage writes. CapabilityRuntime requires host plan authorization, step approval, project match, Tool binding match, existing ToolRuntime execution, and independent Capability verification. Deterministic mode has zero model calls; hybrid mode has separate input/output token caps. | AgentRuntime now routes an explicitly matched EEP into CapabilityRuntime and preserves tool observations, run status, Experience retrieval/presentation/outcome usage, Episode reconstruction and learning scheduling. A real read-only ToolRuntime integration test covers this path. The approval-wait path still does not create the existing WaitService pending-call record, and real write/approval/recovery integration remains unproven. |
| C — Deterministic tests and CI | **Partial / pending latest run** | New tests cover fingerprints, builder, EEP, CapabilityRuntime, mode routing, shadow no-side-effects, harness controls and D1-D5 gold fixtures. PR #22 validation run #455 passed architecture lint and the expanded Experience Foundation suite, including AgentRuntime→CapabilityRuntime→real read-only ToolRuntime lifecycle integration. | A later change now promotes successful independent Capability verification into technical verification; that exact latest commit still needs a fresh CI run. No local test execution was possible. |
| D — Experiment harness and fixtures | **Partial** | Six arms are defined: C0, C1, T1, T2, T3 and Capability-only. Harness enforces zero-model T1, local-only C1, bounded T2, served-model identity for T3, independent evidence, control contamination checks and token/time/tool-call metrics. Synthetic gold fixtures cover D1-D5 plus negative transfer, stale, contested and cross-project cases. | Synthetic fixtures are not representative real tasks. Need a reviewed, resettable real-task pack, gold Experience labels, independent file/state verifiers, matched repetitions and replay manifests. |
| E — Provider credentials and model identity | **Fail / not run** | Round 11 evidence showed configured deepseek-chat but served responses were deepseek-flash. The harness now requires served-model identity whenever a model call occurs. | No Round 12 DeepSeek credential preflight has been run. Need exact endpoint/model confirmation, no silent fallback, token accounting and one bounded hybrid request test. |

## Implemented contracts and boundaries

### 1. Experience Fingerprint

The fingerprint facets are target, object, relations, mechanism, constraints, capabilities / grounded Tool choices, and outcomes.

Fingerprints are derived from explicit structured Experience fields; the builder does not recursively scrape free text. Experience-selected Tool IDs are retained as tags. Tool arguments, parameter schemas and argument mappings are rejected from Fingerprints.

The local matcher uses project-scoped FTS candidate recall followed by deterministic facet scoring, hard constraint checks, maturity/freshness checks and an explainable trace. Similarity is candidate evidence only; it is not a general proof of transferability.

### 2. Experience and Capability boundary

Experience retains the decision of which Tool to use and why. Capability owns argument binding, validation and verification. EEP carries both the Experience-selected Tool name and the matching Capability ID, but no argument values or schemas. CapabilityRuntime rejects a Tool/Capability mapping mismatch and delegates the actual call to ToolRuntime.

### 3. EEP and execution modes

EEP steps include intent, Tool, Capability, dependencies, preconditions, expected outcome, verification, risk, approval, fallback and optional bounded model subtask policy.

The plan is explicitly non-authorizing (executionAuthorized: false). A host authorization callback is required before execution; step-level approval is separately checked. CapabilityRuntime independently verifies each result and stops on failure.

The pure mode router selects:
- deterministic execution for strong, in-scope plans with available Capabilities;
- hybrid execution only for explicitly declared bounded model subtasks;
- normal model exploration when Experience is missing, weak, out of scope or lacks a Capability.

The remaining issue is lifecycle integration: this path must be connected to AgentRuntime without bypassing run state, tool observations, Episodes, acceptance, settlement or audit.

### 4. Round 12 harness

The harness requires all six arms and repeated labelled D1-D5 cases. Arm runners do not receive gold Experience IDs or the independent verifier function. The verifier returns pass/fail plus evidence references. The harness records latency, input/output/total tokens, model calls, tool calls, served models and match metrics.

Synthetic fixtures currently prove the deterministic matcher and fail-closed negative cases. They are scaffolding, not the live evaluation dataset.

## Remaining work before calling the user

1. Finish the approval-wait path so an EEP step requiring approval creates a durable pending state through the existing WaitService and resumes safely; add real write/approval/recovery integration tests.
2. Run the full expanded CI suite on the exact latest candidate commit and fix every failure.
3. Add real, resettable D1-D5 task fixtures from representative StarNight workflows; label gold Experience applicability and negative-transfer cases before running arms.
4. Connect each arm to real implementations: no-Experience baseline, local shadow, Capability-only, Experience deterministic, Experience hybrid and full-model reference.
5. Run a DeepSeek preflight against the exact configured endpoint. Record requested model, served model per response, input/output tokens, latency and fallback behavior. Reject silent model substitution.
6. Re-run readiness gates against the exact candidate commit. Only then ask the user to participate in the live experiment.

## Decision rule

**Do not start live Round 12 yet.** A green CI run alone is insufficient. The required threshold is: end-to-end Runtime lifecycle integration + green deterministic/integration tests + reviewed real-task gold fixtures + valid provider preflight.