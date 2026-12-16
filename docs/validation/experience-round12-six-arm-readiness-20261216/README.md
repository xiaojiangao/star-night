# Round 12 Six-Arm Evaluation Readiness Checkpoint

## Implemented

- Six arm adapters bind the harness to the production AgentRuntime, ExperienceService, CapabilityRuntime and ToolRuntime:
  - C0: no-Experience AgentRuntime baseline;
  - C1: local-only shadow matching;
  - T1: exact-match deterministic Experience EEP;
  - T2: exact-match EEP with bounded model subtask where declared;
  - T3: full-model AgentRuntime with compact Experience context;
  - CAPABILITY_ONLY: deterministic Capability plan without Experience.
- Provider telemetry records model calls, input/output tokens and served model identity. The DeepSeek preflight now requests JSON Output (`response_format: {type: json_object}`) and validates a structured `probe` field instead of exact natural-language text; this prevents harmless explanatory text from causing flaky preflight failures. The bounded DeepSeek resolver rejects model substitution, malformed path selection, out-of-budget inputs and paths not returned by the verified search step. The harness now rejects served-model drift across every model-using arm.
- All arms use the same ToolRuntime instance; C0 is explicitly Experience-free, while T1/T2/T3 share one ExperienceService.
- The repository task pack contains 15 source-grounded tasks (three per D1-D5), five curated control Experiences, project-scoped seeding, exact gold labels and independent evidence verification.
- The task pack is read-only. It does not use the verifier's gold file paths as runner input.
- AgentRuntime's deterministic path uses actual file.search → file.read ToolRuntime calls, verified prior-step output for parameter binding, independent Capability verification, and deterministic result summaries.
- The task pack now lives in runtime core so the local server can assemble the benchmark without importing test-only code. D5 now evaluates the passed provider gate rather than the obsolete pending-preflight state.
- `npm run round12:run` is the local entrypoint. It requires the designated branch and a clean worktree, records the exact Git HEAD, invokes a loopback-only server endpoint, and writes the full JSON result under `.startnight/round12-results/`.
- The server endpoint performs a fresh exact-model DeepSeek preflight, uses the same selected secure Provider profile with resilience disabled, creates an isolated temporary SQLite database, and runs all six arms against a read-only ToolRuntime. The temporary database is removed afterward.

## Gate status

1. **Passed:** GitHub Actions Run #532 passed architecture lint and the expanded Experience Foundation suite on exact head `e299505399918f7e612ac9c1107feea22233724e`. The runner, fixture relocation and served-model guard are newer changes; GitHub Actions Run #569 passed on code head `01b52b235e0031dce1101408e83b39ef5530dca5`, including the structured JSON preflight, runner endpoint and harness identity guard. The branch tip is two documentation-only commits ahead of this tested code head.
2. **Passed locally:** User-reported real DeepSeek preflight returned provider `deepseek`, requested/served model `deepseek-flash`, fallback disabled, exact probe response, 63 input tokens, 35 output tokens and 478.765 ms latency.
3. **Ready:** The runner repeats the provider preflight before starting, freezes the model identity to `deepseek-flash`, seeds the isolated project-scoped Experience pack and verifies all tools are read-only.
4. **Freeze:** The runner captures the exact current Git HEAD and fixture version `star-night-repository-v1` in the result manifest. Default run size is 15 tasks × 6 arms × 3 repeats = 270 trials.

## Explicit scope boundary

This first Round 12 run is a controlled, read-only repository experiment. It does not validate real user Office workflows. Durable EEP write-approval/resume integration remains a separate gate for future write workflows.

**Decision:** The local provider gate is passed, the reproducible runner entrypoint exists, and the complete Experience Foundation CI passed on the structured-preflight implementation. The controlled read-only benchmark is ready to start. Keep PR #26 and PR #27 Draft and unmerged until the results have been reviewed.
