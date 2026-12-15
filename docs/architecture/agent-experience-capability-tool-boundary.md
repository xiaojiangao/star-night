# Agent Experience / Capability / Tool Boundary

**Status:** Accepted architectural correction  
**Date:** 2026-12-16  
**Scope:** Experience learning, retrieval, Runtime usage attribution, and future Capability design.

## Decision

StarNight separates three responsibilities:

1. **Agent Experience — strategy and judgment.** Records what should be done, when, why, in what order, under which conditions, and what outcomes or risks were observed. It may identify a tool by its stable tool name when that choice is part of the reusable strategy.
2. **Agent Capability — methods of execution.** Owns how to perform an action: tool contracts, parameter schemas, argument construction, parameter validation, call protocols, multi-tool procedures, error handling, and result interpretation. The current Runtime may rely on the model's general capability for this work; a first-class Capability subsystem can be added later.
3. **Tool — executable interface.** Exposes the actual operation and its machine-readable contract to the Runtime/model.

**Runtime coordinates them:** retrieve relevant Experience, let the model reason about strategy and choose a tool, use available Capability/tool contracts to construct and validate arguments, execute through ToolRuntime, verify the result, and preserve the trace.

The governing rule is:

> Experience decides strategy and tool choice; Capability decides how to execute that choice; Tool provides the operation; Runtime coordinates and verifies.

## Experience data contract

An Experience strategy step may contain:

- stage / phase;
- action or intent;
- selected tool identifier (optional, and only when supported by actual Episode evidence);
- preconditions and applicability;
- expected outcome;
- verification method;
- evidence references.

An Experience strategy step must not contain:

- concrete tool arguments or argument templates;
- tool input schemas or parameter schemas;
- parameter-generation or parameter-mapping recipes;
- tool protocol details that belong to the tool contract or Capability.

Actual arguments remain in immutable Episode/tool-call evidence and execution audit records. Their presence in an Episode does not make them Experience knowledge. The extraction boundary receives tool identity and status as evidence of tool choice, not the argument payload.

At persistence time, Runtime strips Capability-owned fields from model-proposed strategy objects. This is a deterministic boundary, not a prompt-only convention. Retrieval/context assembly also never exposes legacy parameter fields from older Experience versions.

## Usage attribution

Retrieval and presentation do not prove adoption. A tool call that happens to match a past tool name does not prove Experience use either.

For the current tool-loop implementation:

- the model may make one explicit strategy-selection declaration containing the Experience, strategy, rationale, and intended tool identifier;
- Runtime validates that the strategy is present in the supplied Experience guidance, the tool is exposed, and the tool is among those recorded in that Experience strategy;
- Runtime associates the declaration only with the next actual call to that same tool identifier; adoption is recorded only after that matching call is observed;
- the execution event is recorded only after ToolRuntime returns a real execution result;
- argument equality is deliberately not part of attribution: arguments are generated and validated by Capability/tool contracts;
- if the next real call is to another tool, the pending attribution is discarded;
- an approval checkpoint preserves the declared tool-choice attribution, but no execution is recorded until the approved operation actually runs.

This is an explicit, conservative attribution path. No adoption/execution is inferred from semantic similarity, context presence, or coincidental tool use. Lack of an explicit declaration means usage remains retrieved/presented/outcome, not adopted/executed.

## Compatibility and evidence

- Existing Episode snapshots and tool-call audit rows retain their actual redacted arguments for audit and replay evidence.
- New Experience extraction receives only evidence-backed tool names and statuses.
- Legacy Experience versions may still contain parameter fields; they are ignored in context and removed when a new strategy version is produced.
- The migration does not delete historical Episode evidence or rewrite immutable versions.
- Tool schemas remain owned by the Tool Registry; a future Capability subsystem may add reusable argument-construction knowledge without moving it into Experience.

## Acceptance criteria

1. Extracted Experience can preserve an evidence-backed tool choice without preserving any tool arguments.
2. A model that returns `toolArguments`, `arguments`, or parameter/schema fields cannot persist them in Experience strategy.
3. Experience context can expose the selected tool identifier without exposing legacy parameter fields.
4. The same selected tool may receive different valid arguments on different tasks and still be attributed to the same adopted strategy.
5. A matching tool call without explicit Experience adoption/attribution is not counted as Experience use.
6. An approval-pending call is not counted as executed until approval and actual execution complete.
7. Episode evidence and execution audit retain their original argument records independently of Experience.
