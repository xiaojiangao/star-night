# Round 12 Readiness Audit — 2026-12-16

**Implementation branch:** `feat/round12-six-arm-validation`  
**Frozen model:** `deepseek-flash`  
**Experiment scope:** Controlled, read-only StarNight repository benchmark; six matched arms across D1-D5.  
**Current decision:** The real provider preflight has passed, the local six-arm runner is implemented, and GitHub Actions Run #569 passed on code head `01b52b235e0031dce1101408e83b39ef5530dca5`. The branch tip `6779d68b2f10ea26fd9b45784fa9ddce690816e6` is two documentation-only commits ahead of that green code head. The controlled benchmark is ready to start after pulling the final branch head and restarting the local server.

## Provider identity migration and real preflight

The first local preflight requested the retired `deepseek-chat` name and correctly rejected the response identity `deepseek-flash`. The exact served-model equality check was retained; the CLI, ModelRouter, Provider defaults, preflight service, six-arm runner and evaluation assembly now use `deepseek-flash`.

**Real local preflight evidence — reported by the user on 2026-12-16:**

| Field | Result |
|---|---:|
| Provider | `deepseek` |
| Requested model | `deepseek-flash` |
| Served model | `deepseek-flash` |
| Fallback disabled | `true` |
| Probe response exact match | `true` |
| Input tokens | 63 |
| Output tokens | 35 |
| Total tokens | 98 |
| Latency | 478.765 ms |

No credential or API key is included in the evidence. The local temporary service was stopped and the user's worktree was reported clean after the preflight.

The runner performs a fresh exact-model, no-fallback preflight at experiment start against the same selected secure Provider profile, then creates the experiment client from that exact route. The harness also rejects any model identity drift observed in any arm. The preflight uses DeepSeek JSON Output (`response_format: {type: json_object}`) and validates the `probe` field, avoiding fragile natural-language exact-output matching while retaining provider/model/usage checks.

## Gate status

| Gate | Status | Evidence / remaining condition |
|---|---|---|
| A — Architecture and schema | Ready for read-only benchmark | Fingerprint facets, project-scoped deterministic local matcher, EEP contract, Capability binding and tool-argument/schema boundary are implemented. |
| B — Runtime safety and execution | Ready for read-only benchmark | T1 deterministic and T2 bounded-hybrid paths run through AgentRuntime → CapabilityRuntime → the same ToolRuntime. All six arms are guarded to the same strictly read-only tool allowlist. The runner uses an isolated temporary SQLite project database; the repository is only read. Write approval/resume remains a separate future gate. |
| C — Deterministic tests and CI | **Passed** | GitHub Actions Run #569 passed architecture lint and the full Experience Foundation suite on code head `01b52b235e0031dce1101408e83b39ef5530dca5`, including the structured JSON preflight, runner endpoint, fixture relocation, D5 baseline correction and exact-model harness guard. Only readiness-document edits follow that tested code head. |
| D — Harness and fixtures | Ready, with updated D5 baseline | Six arms: C0, C1, T1, T2, T3 and Capability-only. Fifteen source-grounded repository tasks (three each D1-D5), five curated project-scoped Experiences, source evidence hashes and independent gold verifier. D5 now tests the passed provider gate rather than the obsolete pending state. |
| Gate E — Provider identity | **Passed locally** | User-reported real DeepSeek preflight: requested = served = `deepseek-flash`, fallback disabled, exact probe response, valid usage (63/35 tokens), 478.765 ms. The runner repeats this check immediately before each benchmark. |

## Experiment arms

- **C0:** Production AgentRuntime baseline with Experience disabled.
- **C1:** Local Experience matching in shadow mode; no execution influence.
- **T1:** Exact-match Experience-led deterministic EEP; zero model calls.
- **T2:** Experience-led EEP with only bounded, explicitly declared model subtasks.
- **T3:** Full-model AgentRuntime with compact Experience context.
- **CAPABILITY_ONLY:** Deterministic Capability plan without Experience.

All arms use the same project-scoped read-only ToolRuntime. The harness records correctness, independent evidence verification, wall time, model calls, input/output/total tokens, served model IDs and tool calls. A model identity different from the frozen model aborts the harness. Speed or token reduction is not a benefit if correctness falls.

## Running the frozen benchmark

The implementation head has a green Experience Foundation CI run. After pulling the final branch head:

1. Pull the exact branch head and ensure the worktree is clean.
2. Start the normal local StarNight server with the secure DeepSeek profile configured.
3. From the repository root, run `npm run round12:run`.
4. The command requires branch `feat/round12-six-arm-validation` and a clean worktree, captures the exact Git HEAD as `baselineCommit`, runs 15 tasks × 6 arms × 3 repeats by default (270 trials), and saves the full JSON result under `.startnight/round12-results/`.
5. To change repetitions, set `STARTNIGHT_ROUND12_REPEATS`; the default is 3. The runner performs a new real provider preflight and uses a no-fallback client.

The HTTP runner endpoint is loopback-only. It creates an isolated temporary SQLite project database, seeds only the curated repository Experiences, exposes only the read-only tool allowlist, and removes the temporary database after the run. It does not write to the user's normal project database or modify repository source files.

## Freeze and merge rules

- Freeze fixture version `star-night-repository-v1`, the exact source commit captured by the runner, model `deepseek-flash`, repeats, and the complete arm/task set in the result JSON.
- Do not alter fixtures, arm code, verifier, model, or task pack during a matched run. Any change requires a new run ID and baseline commit.
- Keep PR #26 and PR #27 Draft and do not merge until the experiment results are reviewed.
- This first experiment is a controlled, read-only repository benchmark. Durable WaitService approval/resume and write-capable Experience execution require separate integration tests before any write experiment.
