# Experience-First Integration Contract

Status: active integration contract
Date: 2026-12-29

## Non-negotiable architecture rule

The Experience module is the product's architectural core and must remain complete. Every other subsystem is an adaptation target, including the current mainline runtime, Capability/Tool layers, persistence, desktop IPC, UI, Office/Browser tools, and Cluster.

The mainline is not the authority that defines or limits Experience semantics. Integration must preserve the complete Experience lifecycle:

Episode -> Evidence -> Claim -> Learning -> Promotion -> Applicability -> Runtime use -> Feedback / outcome settlement.

No adapter may bypass, replace, weaken, or fork that lifecycle.

## Authority and responsibility boundaries

- **Experience** owns reusable methods, applicability, evidence quality, promotion state, positive/negative transfer decisions, and the decision to reuse or reject a method.
- **CapabilityRuntime** is the only execution bridge from an Experience EEP step to a concrete tool. EEP remains non-authorizing; plan authorization, step authorization, argument binding, execution, verification, and evidence collection remain code-owned.
- **ToolRuntime** owns concrete tool execution controls: context/project scope, capability checks, approvals, audit, concurrency, cancellation, schema validation, and result limits.
- **Adapters** implement concrete operations only. They do not own a second production registry, policy engine, approval authority, execution runtime, or Experience decision logic.
- **Desktop IPC** transports requests and results. It must preserve trusted-sender checks, project identity, approval context, audit identity, and cancellation semantics.
- **UI** presents Experience decisions, execution state, review/approval, evidence, and deliverables. It must not become an alternate policy or execution authority.
- **Cluster** coordinates remote workers only after project isolation, authorization, idempotency, evidence provenance, and root-workflow settlement are preserved.

## Adapter contract

An adapted tool is eligible for Experience use only when all of the following are true:

1. It is registered in the existing ToolRegistry; there is no parallel production registry.
2. Its handler is invoked only by the existing ToolRuntime.
3. Its Capability is explicitly registered in the Experience CapabilityRuntime with stable id, abstractId where appropriate, toolName, bindArguments, and verify.
4. The EEP step references that Capability; model-supplied arbitrary tool names or raw tool arguments are not executable authority.
5. Project scope is derived from the active project context, never from untrusted tool args.
6. File access uses the mainline's canonical workspace/path safety checks. Adapter-local lexical path checks are not sufficient because symlinks can escape the workspace.
7. Read/write/network/exec effects, approval, verification, and proof semantics are declared in the existing ToolDefinition and enforced by ToolRuntime.
8. Writes are not exposed as read tools or as unreviewed generic calls. They require the existing approval and business-proof/recovery path.
9. The adapter returns structured data and evidence. A successful handler return alone is not a verified business outcome.
10. Missing optional dependencies fail explicitly and do not silently degrade into success.

## PR #34 inventory disposition

PR #34 is a source archive, not a merge unit. Its value is assessed by capability, not by whether its branch can be merged wholesale.

- Office adapters (Excel, Word, PDF, PPT, CSV): preserve and adapt individually.
- Browser, OCR, visual verification, formula recalculation, and video: preserve where dependencies, project scope, network policy, and verification can be made explicit.
- Filesystem and Shell adapters: do not transplant their path/execution guards as-is; reimplement or adapt through mainline workspace and command-execution security.
- Atomic write, backup, undo, template audit: reuse useful algorithms only behind mainline backup/recovery, authorization, and verification services.
- MCP: treat remote tools as external capabilities with explicit allowlists, schemas, project-scoped authorization, egress policy, audit, and result provenance.
- Desktop Browser/IPC: adapt to the existing Electron main/preload security boundary.
- Shell UI: integrate into the existing renderer and Experience task lifecycle; standalone components or styles are not accepted as a completed product surface.
- Cluster Registry/Coordinator/Worker: defer until a remote execution design can prove project isolation, identity, authorization delegation, idempotency, evidence provenance, and root-workflow settlement.

## Integration sequence and gates

### Gate 0 — protect Experience
- Keep Experience source and tests unchanged unless a change is required to preserve or improve Experience semantics.
- Run Experience Foundation CI and focused Experience regression tests after every integration batch.
- No UI/tool/desktop requirement may redefine Experience states or promotion thresholds.

### Gate 1 — read-only adapter vertical slice
- Select one low-risk adapter capability.
- Map its input/output schema to the existing ToolDefinition.
- Register it in the existing ToolRegistry and expose it through an explicit Experience Capability with code-owned argument binding and verification.
- Prove that direct unregistered calls, cross-project context, unsafe paths, and writes are rejected.
- Do not enable write, shell, browser submission, or network egress in this first slice.

### Gate 2 — reversible local writes
- Add one write capability at a time.
- Reuse the existing approval issuer, backup/recovery, result verifier, and audit trail.
- Require explicit approval and verified postconditions before root-workflow settlement.

### Gate 3 — Browser/MCP and external effects
- Add explicit network scopes, domain allowlists, user takeover, egress classification, redaction, audit, and external-effect verification.
- Keep credentials and secrets out of tool arguments, model context, and evidence payloads.

### Gate 4 — desktop UI and IPC
- Wire the UI to actual AgentRun/WorkPlan/Experience state and existing IPC trust checks.
- Verify at multiple window sizes and test file/session/approval/task interactions.
- Visual acceptance is a separate human gate; CI cannot substitute for it.

### Gate 5 — distributed execution
- Only after local execution is complete and stable, add remote coordination with verifiable worker identity, scoped grants, artifact references, replay protection, and end-to-end workflow settlement.

## Merge policy

- Keep one integration workstream and one eventual integration PR; do not create parallel UI/tool/cluster PRs to work around architectural integration.
- Do not merge PR #34 wholesale or rebase its entire historical branch onto the mainline.
- Do not merge PR #35; its changes are source material within the same integration workstream.
- A capability is accepted only after code, deterministic tests, Experience regression, and relevant security checks pass.
- Real-model and real-desktop checks are milestone gates, not repeated after every code edit.