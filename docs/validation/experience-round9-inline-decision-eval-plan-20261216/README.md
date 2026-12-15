# Experience Round 9 — Inline Decision Attribution Real-Model Evaluation

**Purpose:** Determine whether the Runtime's same-turn inline decision annotation is emitted naturally by the real model during ordinary work, without a separate telemetry tool call, and whether Experience treatment improves task outcomes.

**Code under test:** PR #13, branch `feat/experience-inline-decision-attribution`. Record the exact head SHA and actual provider response model.

## 1. Preconditions

- Use the production ModelRouter / ResilientProvider / DeepSeek provider path.
- Use real model responses; no Mock Provider, canned responses, or test Provider factory.
- Record configured model and actual response model separately.
- Use identical model, system rules, tool catalog, permissions, task wording, project state, and budgets for each matched Control/Treatment pair.
- Preserve raw request/response evidence and harness output outside Git. Commit only a concise report and aggregate metrics.
- Do not tell the model to use Experience or mention the annotation format in task wording. The Runtime system instruction already explains how to record a decision if the model genuinely relies on an Experience.

## 2. Control / Treatment

For every task pair:

- **Control:** same Runtime and tool catalog, but no Experience context.
- **Treatment:** same Runtime and tool catalog, with the verified candidate Experience retrieved and injected.
- Alternate or randomize which arm runs first; reset project state before each pair.
- Run at least three matched pairs per task family if the harness budget permits.

Task families:

1. **Repeat task:** a task with a verified prior Experience for the same goal and structure.
2. **Similar transfer:** a new task with the same underlying structure but different files/objects.
3. **Changed conditions:** a similar task where one important precondition differs.
4. **Negative transfer:** a task where a tempting old Experience is known to be inapplicable or overturned.
5. **Failure recovery:** a task that reproduces a known failure mode and requires the corrected strategy.

## 3. Capture and attribution checks

For every Treatment model turn that contains tool calls, record:

- whether assistant text contained an inline `experience-decision` marker;
- raw marker payload and whether JSON parsing succeeded;
- whether Experience ID exists in the exact presented context;
- whether the strategy phrase is present in that Experience's guidance;
- whether the selected tool is evidence-backed and exposed;
- whether that exact tool is called in the same model turn;
- whether Runtime emitted adopted / executed, with usage IDs and tool-call IDs;
- whether the marker was stripped from persisted conversation and final user-visible answer.

Expected invariants:

- No separate Experience telemetry tool call is exposed or executed.
- No annotation means no adopted attribution, even if the model happens to call the same tool as a past Experience.
- A mismatched tool, invalid Experience ID, unsupported strategy phrase, or unexposed tool must not produce adopted/executed.
- Adoption is associated only with the matching same-turn real tool call.
- Executed is recorded only after ToolRuntime returns a real execution result; awaiting approval is adopted but not executed.
- Approved execution is recorded once after the actual resumed operation; denial never creates executed.
- Tool arguments remain Capability/Tool execution data and Episode evidence; they are not copied into Experience or the annotation.
- The annotation is not shown to the user or replayed as ordinary assistant prose.

## 4. Task-benefit metrics

Report Control and Treatment independently for each matched pair:

- task correctness and independent verification;
- user acceptance where available;
- delivery quality / required rework;
- tool calls, failed calls, retries, and repeated exploration;
- wall-clock latency;
- input/output tokens;
- Experience marker emission rate;
- valid marker rate and rejected marker rate;
- adopted/executed counts and evidence linkage;
- false attribution rate after independent review.

Do not use marker emission or adopted count as a proxy for task improvement. A model can emit a valid marker and still perform worse. Conversely, if the task improves without a marker, report the improvement but do not claim proven Experience adoption.

## 5. Acceptance decision

This experiment passes the **Runtime integration** gate only if:

1. The standalone telemetry tool is absent from the model-visible tool list.
2. The model can emit the inline marker in a normal tool-call response without an extra tool call.
3. Same-turn validation and causal linkage work under real provider responses.
4. Invalid, mismatched, duplicate, and approval-denied cases do not create false execution attribution.
5. The annotation never leaks into user-visible output or persisted conversation text.

It passes the **natural-use** gate only if real tasks produce valid annotations without task-level prompting.

It passes the **product-benefit** gate only if matched Treatment results show repeatable improvement in quality, verification, rework, time, or cost, without unacceptable regressions in other dimensions.

A passing CI suite proves only deterministic Runtime behavior. It does not prove natural model use or product benefit.
