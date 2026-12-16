# Round 12 Runtime Lifecycle Validation Checkpoint

This validation head includes the AgentRuntime deterministic/hybrid Experience EEP path.

The path is gated by:
- a local shadow match for the same Experience ID;
- explicit direct/adaptable applicability decision and score;
- same-project EEP and ToolRuntime context;
- a CapabilityRuntime backed by the exact AgentRuntime ToolRuntime instance;
- host plan authorization and per-step approval;
- Capability argument binding, ToolRuntime execution and independent verification.

On completion, AgentRuntime records tool observations, run status, technical verification, Experience retrieval/presentation/outcome usage, Episode reconstruction and learning scheduling.

The test fixture uses the real read-only ToolRuntime against a temporary project file. It is a deterministic integration test, not a live user task or DeepSeek evaluation.

Previous CI run #439 passed architecture lint and exposed one harness-test assertion-order issue; the assertion has been corrected. This checkpoint awaits the next full CI run.
