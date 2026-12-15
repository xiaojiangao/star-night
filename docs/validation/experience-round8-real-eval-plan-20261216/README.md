# Experience Round 8 — Real DeepSeek Evaluation Plan

**Purpose:** Validate the corrected Experience / Capability boundary and the new explicit strategy-selection trace. This is a test plan, not a result report.

**Code under test:** PR #12, branch `fix/experience-learning-tool-evidence-input`. Record the exact tested head SHA and actual provider/model response metadata in the result report.

## 1. Preconditions

- Use the production ModelRouter / ResilientProvider / DeepSeek path.
- Use a real DeepSeek API response; no Mock Provider, canned model output, or test Provider factory.
- Record configured model and actual response model separately.
- Keep the control and treatment on the same model, task, tool availability, permissions, and execution environment.
- Preserve raw request/response evidence and harness artifacts outside Git. Commit only the concise report and aggregate metrics.

## 2. Boundary and extraction checks

For each generated Candidate:

1. Strategy may retain a tool identifier only when the step cites a matching `tool_call:<id>` evidence reference and that Episode contains the same tool with succeeded/failed status.
2. A tool choice with no matching evidence must be removed from the persisted strategy step.
3. `toolArguments`, `tool_arguments`, `arguments`, `args`, parameter schemas, and parameter mappings must not survive anywhere in Experience strategy, including nested objects.
4. The extraction model input may include tool-call id, tool name, and status, but must not include `argsRedacted`.
5. The immutable Episode snapshot must still retain its original redacted arguments.
6. Prepared Experience context must expose the stable Experience ID and evidence-backed tool names, but no legacy parameter fields.

## 3. Usage attribution checks

Run these as isolated cases with known verified Experiences:

| Case | Model declaration | Next real tool call | Expected |
|---|---|---|---|
| Explicit matching selection | `experience.select_strategy` references a presented Experience, exact guidance phrase, rationale, and tool X | Tool X with task-specific arguments | adopted + executed |
| Different parameters | Same as above, with a different valid argument object from the historical Episode | Tool X succeeds | adopted + executed; no argument-equality requirement |
| Tool mismatch | Select tool X | Tool Y instead | no adopted/executed attribution |
| No declaration | No selection declaration | Tool X happens to match a past Experience | no adopted/executed attribution |
| Invalid declaration | Unknown Experience, absent strategy phrase, or tool not listed in that Experience | Any tool | selection rejected; no adopted/executed |
| Approval pending | Valid selection for tool X | Tool X returns awaiting_approval | adopted only; no executed yet |
| Approval approved | Continue the same checkpoint | Approved tool X actually runs | executed recorded once |
| Approval denied | Valid selection then user denies | Tool X never runs | no executed; blocked outcome |

Confirm idempotency under retries and ensure duplicate provider call IDs do not create duplicate usage events.

## 4. Task-benefit comparison

Repeat the Round 7 task families with a matched control/treatment pair:

- same task;
- structurally similar transfer;
- changed conditions;
- negative transfer / false old Experience.

Control: same AgentRuntime and tools, without injecting the candidate Experience.

Treatment: same setup with the verified Experience context and explicit strategy-selection tool enabled.

Report per case:

- task outcome and independent verification;
- user acceptance if available;
- tool calls and failures;
- latency;
- input/output tokens;
- retries and repeated exploration;
- whether the model made a valid `experience.select_strategy` declaration;
- whether the declared tool matched the next actual tool call;
- adopted/executed/outcome events and their evidence IDs.

Do not infer product benefit from successful usage attribution alone. Compare task quality, verification, latency, token cost, and tool-call cost against control. Round 7 did not establish a repeatable benefit, so this round must report neutral or negative results honestly.

## 5. Acceptance decision

Round 8 is successful only if:

- the Experience / Capability boundary holds at both extraction and persistence;
- the model can select a relevant Experience and its tool without receiving historical tool arguments;
- usage attribution is causal and evidence-backed, including approval recovery;
- negative and mismatched cases do not create false adoption/execution;
- task outcomes and costs are reported independently from attribution correctness.

A passing test suite alone does not prove DeepSeek uses Experience in real work. A successful attribution fixture alone does not prove task improvement.
