# Round 12 Six-Arm Evaluation Readiness Checkpoint

## Implemented

- Six arm adapters now bind the harness to the production AgentRuntime, ExperienceService, CapabilityRuntime and ToolRuntime:
  - C0: no-Experience AgentRuntime baseline;
  - C1: local-only shadow matching;
  - T1: exact-match deterministic Experience EEP;
  - T2: exact-match EEP with bounded model subtask where declared;
  - T3: full-model AgentRuntime with compact Experience context;
  - CAPABILITY_ONLY: deterministic Capability plan without Experience.
- Provider telemetry records model calls, input/output tokens and served model identity. The DeepSeek hybrid resolver rejects model substitution, malformed path selection, out-of-budget inputs and paths not returned by the verified search step.
- All arms use the same ToolRuntime instance; C0 is explicitly Experience-free, while T1/T2/T3 share one ExperienceService.
- The repository task pack contains 15 source-grounded tasks (three per D1-D5), five curated control Experiences, project-scoped seeding, exact gold labels and independent evidence verification.
- The task pack is read-only. It does not use the verifier's gold file paths as runner input.
- AgentRuntime's deterministic path uses actual file.search → file.read ToolRuntime calls, verified prior-step output for parameter binding, independent Capability verification, and deterministic result summaries.

## Remaining readiness conditions

1. Run the expanded CI suite on this exact head and fix all failures.
2. Run the in-app DeepSeek preflight once against the configured secure provider profile. It must report the exact requested/served model, input/output tokens and latency with fallback disabled.
3. Confirm the experiment uses the repository fixture project only, with no write-capable Capability registered.
4. Freeze the task-pack version and candidate commit before the first matched six-arm run.

## Explicit scope boundary

This first Round 12 run is a controlled, read-only repository experiment. Durable EEP write-approval/resume integration remains a separate blocker for write workflows, but is not exercised by this experiment.

**Decision:** Not ready until the exact-head CI and one real DeepSeek preflight both pass.
