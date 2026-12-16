# Round 12 Readiness Audit — 2026-12-16

**Implementation branch:** `feat/round12-six-arm-validation`  
**Experiment scope:** Controlled, read-only StarNight repository benchmark; six matched arms across D1-D5.  
**Current decision:** Implementation and deterministic test suite are prepared. Live run remains blocked only on a successful real DeepSeek preflight using the current official model name.

## What changed after the first preflight

The local preflight requested `deepseek-chat` and correctly rejected the response identity `deepseek-flash`. This is not evidence of a hidden StarNight fallback: DeepSeek's official API changelog records retirement of the legacy `deepseek-chat` / `deepseek-reasoner` names and identifies `deepseek-flash` as the current Flash API name. The official API documentation now lists `deepseek-flash` and `deepseek-v4-pro`.

Round12 defaults have therefore been updated to `deepseek-flash` in the CLI preflight, ModelRouter, Provider default, preflight service, six-arm runner and evaluation assembly. The exact served-model equality check remains strict. The preflight HTTP error now returns safe `requestedModel` and `servedModel` fields (never credentials), and the CLI prints them.

## Gate status

| Gate | Status | Evidence / remaining condition |
|---|---|---|
| A — Architecture and schema | Ready for read-only benchmark | Fingerprint facets, project-scoped deterministic local matcher, EEP contract, Capability binding and tool-argument/schema boundary are implemented. |
| B — Runtime safety and execution | Ready for read-only benchmark | T1 deterministic and T2 bounded-hybrid paths run through AgentRuntime → CapabilityRuntime → the same ToolRuntime. All six arms are guarded to the same strictly read-only tool allowlist. Write approval/resume remains a separate future gate and is not exercised here. |
| C — Deterministic tests and CI | Passed on exact head after model-name update | GitHub Actions Run #531 passed architecture lint and the full expanded Experience Foundation suite on exact head 8e7235bb5930c8495882c625bbc4900e8a667ac1 after the model-name and diagnostics update. |
| D — Harness and fixtures | Ready | Six arms: C0, C1, T1, T2, T3 and Capability-only. Fifteen source-grounded repository tasks (three each D1-D5), five curated project-scoped Experiences, pinned source-file evidence hashes, independent verifier and gold labels withheld from runners. This validates the runtime mechanism on a controlled repository task pack; it is not a substitute for later user-workflow validation. |
| E — Provider identity | Pending local preflight | Run `npm run round12:provider-preflight` with the current default `deepseek-flash`. Require requested model = served model, exact probe response, valid input/output tokens and fallback disabled. |

## Experiment arms

- **C0:** Production AgentRuntime baseline with Experience disabled.
- **C1:** Local Experience matching in shadow mode; no execution influence.
- **T1:** Exact-match Experience-led deterministic EEP; zero model calls.
- **T2:** Experience-led EEP with only bounded, explicitly declared model subtasks.
- **T3:** Full-model AgentRuntime with compact Experience context.
- **CAPABILITY_ONLY:** Deterministic Capability plan without Experience.

All arms use the same project-scoped read-only ToolRuntime. The harness records correctness, independent evidence verification, wall time, model calls, input/output/total tokens, served model IDs and tool calls. It must not treat speed or token reduction as a benefit if correctness falls.

## Freeze rule

Do not start matched six-arm repetitions until:
1. Exact implementation head `8e7235bb5930c8495882c625bbc4900e8a667ac1` has passed GitHub Actions Run #531.
2. The local real DeepSeek preflight passes on `deepseek-flash`.
3. The task pack and candidate commit are frozen and recorded in the run manifest.

The first experiment remains read-only. Durable WaitService approval/resume and write-capable Experience execution require their own integration tests before any write experiment.
