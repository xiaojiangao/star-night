# Round 8 UI and Workflow Continuity Follow-up

## UI redesign

The previous fixed bottom-right assistant overlay was removed. It covered document content and could sit above the task queue drawer.

The assistant now has three layout states:

- **No project / new conversation:** a centered Manus-inspired composer is the primary workspace entry. The empty document canvas is hidden rather than painted underneath the composer.
- **No project / active conversation:** the conversation occupies a centered, bounded main column; the transcript scrolls and the composer remains in-flow at the bottom.
- **Project workspace:** the assistant is a centered, in-flow dock below the document canvas. Its height is reserved by the layout; it no longer overlays files or task details.

The Agent task panel remains within the existing assistant experience but has its own scroll region. Opening the task queue gives it foreground priority and hides the assistant dock until the queue is closed. The multiline composer retains its 220px maximum height.

## Workflow report continuity

The workflow history reader now budgets the root task and recent runs before serializing large historical observations. Large output from the first failed run is compacted rather than consuming the entire history budget. Root intent and later approved changes / verification runs are retained when they fit the bounded history window.

The Agent task continuation no longer slices the serialized evidence at an arbitrary 20,000-character boundary. The backend provides the bounded history payload.

## Regression coverage

- `tests/chat-experience.test.mjs`: centered new-chat state, full conversation stage, in-flow project dock, composer growth, and task queue layering.
- `tests/agent-tool-approval-learning.test.mjs`: root run with oversized observations must not erase later `project.file_update` and successful `project.command` observations.

## CI follow-up

The Shell Renderer test contract was updated to assert the stateful `is-chat-stage` / `is-home` composer layout instead of the removed static dock markup.

## Acceptance status

Code is committed on `integration/product-assembly`. CI and a new Windows desktop artifact are pending. Desktop acceptance is still required for visual balance, task queue visibility, document workspace behavior, and the full syntax-error repair/report workflow.
