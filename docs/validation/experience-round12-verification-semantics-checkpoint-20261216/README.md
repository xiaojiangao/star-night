# Round 12 Verification Semantics Checkpoint

The AgentRuntime EEP path now treats independently verified Capability steps as technical verification evidence when the generic work verifier would otherwise classify a read-only run as unverified solely because it produced no edit transaction.

The override is deliberately narrow:
- only a succeeded EEP execution;
- at least one step;
- every step status is verified;
- the generic technical verifier did not already report a failure.

Tool failures, failed Capability verification, incomplete execution, approval waits and cancellation are not promoted to verified.

When technical verification passes but no user acceptance exists, the outcome remains partial_success rather than success. This preserves the distinction between technical correctness and user acceptance.

This patch requires a fresh CI run. It does not make the Round 12 live experiment ready.
