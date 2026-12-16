# Exact Local Match Routing Checkpoint

The local Fingerprint matcher now has a conservative deterministic classifier:

- direct execution eligibility requires a shadow candidate;
- target, object, mechanism and constraints must all be present in the task fingerprint;
- every populated task facet must match exactly;
- partial or merely similar matches do not become direct and remain on the normal model-exploration path.

AgentRuntime uses this classification when no explicit applicability decision is supplied. It still requires the same Experience ID to appear in the local shadow result, a project-matched EEP, available Capabilities and host authorization.

This checkpoint adds no similarity-based automatic transfer. Adaptable transfer remains a later, separately validated path.
