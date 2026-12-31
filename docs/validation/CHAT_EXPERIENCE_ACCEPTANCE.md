# Chat experience acceptance

This change separates ordinary conversation from project retrieval.

## Implemented behavior

- The default composer mode is ordinary chat and streams directly from the selected model.
- Ordinary chat does not require an open project and does not call project indexing, retrieval, evidence verification, or project-memory writes.
- Project and file modes continue to use the existing evidence-oriented ask flow.
- Agent tasks continue to use the existing AgentRuntime and approval flow.
- The composer grows with entered text up to a bounded height; the assistant panel floats over the document workspace rather than consuming a second workspace column.
- The assistant identity is displayed as StarNight.

## Deterministic regression coverage

`tests/chat-experience.test.mjs` covers the chat stream route, conversation history, default mode, composer sizing, floating panel, and project-memory isolation.

## Desktop acceptance still required

After the next Windows desktop artifact is built, verify:
1. Sending `hello` in default mode produces a normal model reply without project retrieval metadata.
2. Project and file modes still retrieve evidence as before.
3. Multi-line composer input grows and remains scrollable at the height limit.
4. The floating assistant does not compress the document canvas or block file navigation.
5. Agent tasks retain their existing execution, approval, continuation, and report behavior.

Status: implementation committed; automated checks and packaged desktop acceptance are pending.
