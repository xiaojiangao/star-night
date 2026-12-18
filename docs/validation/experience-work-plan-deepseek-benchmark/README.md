# Experience-driven WorkPlan DeepSeek benchmark

This is the first controlled, read-only benchmark for the production WorkPlan path.

## What it compares

- **C0_FULL_AGENT**: the production AgentRuntime + ModelRouter/ResilientProvider + DeepSeek + project ToolRuntime, without Experience services.
- **E1_EXPERIENCE_RUNTIME**: the same production AgentRuntime and ToolRuntime, with the project Experience Engine and Runtime-owned WorkPlan enabled.

The treatment must match a Verified Experience locally, execute its Capability-backed plan, and return the verified source content to the caller. The independent verifier checks both the actual ToolRuntime read evidence and the final answer's exact markers and source paths. The runner fails if the treatment silently falls back to full-agent exploration.

## Fixture design

D1–D5 increase the number of source files from one to five and add progressively more context lines per source file. Both arms receive the same task text and project workspace. The exact source manifest is included in the task text for both arms; E1 also receives that same manifest in structured task-scoped Capability inputs so its binders can resolve concrete read arguments. C0 must interpret the same manifest and issue ordinary read-only tool calls. This deliberately isolates plan execution and verification after the source inventory is known; it does not measure source discovery. Decoy files remain in the workspace as irrelevant distractors but are explicitly outside the supplied manifest. The Experience stores only ordered read operations and Capability references. Concrete paths remain task input/current task context and are bound by Capability code, never stored in Experience.

Before measured trials, each case performs one real DeepSeek C0 seed run. An independent verifier checks the seed's file-read results and evidence references. The runner then creates a curated Candidate Experience from that real Episode and moves it to Verified with the seed evidence. This is a controlled runtime experiment, not a test of automatic Experience extraction quality.

The treatment only registers read-only capabilities (\`file.read\`, \`file.stat\`, \`file.search\`, \`workspace.list\`, \`knowledge.search\`, \`project.status\`). No edit, apply, save, shell, or network operation is available.

## Run

PowerShell:

\`\`\`powershell
$env:DEEPSEEK_API_KEY = "..."
$env:STARTNIGHT_DEEPSEEK_MODEL = "deepseek-flash"
$env:STARTNIGHT_WORK_PLAN_REPEATS = "1"
$env:STARTNIGHT_WORK_PLAN_BASELINE_COMMIT = "<exact-commit-sha>"
npm run experience:work-plan:deepseek
\`\`\`

Use a repeat count of 1 for the first preflight. Increase it only after the first result is reviewed. The default is one repeat.

With one repeat, the runner performs ten real DeepSeek seed tasks (five evidence-read cases and five symbol-read cases), followed by ten measured C0 tasks and ten measured E1 tasks; E1 is expected to use zero model calls when its plan matches. Each C0 task may require multiple model turns. Seed tokens, tool calls and retries are reported separately from measured trials. The runner requires an explicit DeepSeek API key and model identity. It has no Mock or local-provider fallback. Each actual provider response is checked against the requested model. Temporary benchmark projects are created and removed after the run; the user's existing project files are not used.

## Measurements and acceptance

Each measured trial records independent strict-pass evidence, elapsed time, model calls, ToolRuntime calls, input/output/total tokens, served model identity, plan use, plan steps, and Experience IDs used. Results are grouped by D1–D5. The report also calculates per-difficulty total/input/output token, time, model-call and tool-call savings, plus linear savings slopes across D1–D5. A positive token/time slope means the Experience advantage grows as task difficulty increases; this is reported separately from the accuracy/efficiency acceptance gate.

The initial acceptance gate requires:
1. E1 strict-pass rate is not lower than C0.
2. E1 mean token use is lower than C0.
3. E1 median duration is lower than C0.
4. Every E1 trial proves a real Experience ID was used; every C0 trial proves zero Experience use.

The runner writes a JSON result under \`docs/validation/experience-work-plan-deepseek-<timestamp>/results.json\`.

CI validates code and deterministic tests only. It does not run this live DeepSeek benchmark. A passing CI result is not a substitute for the live preflight.
