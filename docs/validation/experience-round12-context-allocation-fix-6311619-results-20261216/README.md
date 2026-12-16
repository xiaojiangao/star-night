# Round 12 最新修复分支验证结果（2026-12-16）

## 测试基线

- 分支：`fix/round12-experience-context-allocation`
- 实际运行提交：`6311619c420ad5415578523e171df653ed5c7a32`（`6311619`）
- fixture 版本：`star-night-repository-v4`
- 运行 ID：`round12:f55223ab-5418-44d8-bb7d-3439e007f0da`
- 规模：15 个任务 × 6 个实验臂 × 1 次重复 = **90 个试次**
- 运行命令：`STARTNIGHT_ROUND12_REPEATS=1 npm run round12:run`
- 运行前独立预检：`requestedModel = servedModel = deepseek-flash`，`fallbackDisabled = true`，`responseMatchesProbe = true`（99 + 50 = 149 tokens，599.321ms）
- 运行内预检：`requestedModel = servedModel = deepseek-flash`，`fallbackDisabled = true`，`responseMatchesProbe = true`（99 + 34 = 133 tokens，470.623ms）
- 模型身份：全部试次 `servedModels = deepseek-flash`
- 清理状态：`complete`

## 结果汇总

| 实验臂 | Strict Pass | 任务答案正确率 | Verifier Pass | Execution Complete | Gold Experience 命中 | 中位耗时 (ms) | 平均 Tokens | 平均模型调用 | 平均工具调用 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| C0 | 13/15 (86.7%) | 100% (15/15) | 15/15 | 13/15 | N/A | 18987.006 | 104819.3 | 6.733 | 11.2 |
| C1 | N/A | N/A | 15/15 | N/A | Recall/Precision = 1 | 4.995 | 0 | 0 | 0 |
| T1 | 15/15 (100%) | 100% (15/15) | 15/15 | 15/15 | 15/15 (100%) | 33.77 | 0 | 0 | 2 |
| T2 | 13/15 (86.7%) | 86.7% (13/15) | 13/15 | 13/15 | 13/15 (86.7%) | 538.389 | 126.4 | 0.6 | 1.867 |
| T3 | 0/15 (0%) | 100% (15/15) | 0/15 | 14/15 | 0/15 (0%) | 38762.696 | 74968.5 | 6.733 | 8.667 |
| CAPABILITY_ONLY | 15/15 (100%) | 100% (15/15) | 15/15 | 15/15 | N/A | 13.123 | 0 | 0 | 2 |

## 关键现象

1. **T3 的 Strict Pass 与 Experience 命中均为 0/15**
   - 15/15 任务答案正确，14/15 执行完整（`d5-03` 为 `partial` / `tool_failure`）。
   - 15 条 T3 记录均有非空 `presentedIds`，但 `experienceIdsUsed` 全部为空。
   - 新归因口径只把 `experienceUsageEvents` 中 `stage=executed` 且 `detail.status=succeeded` 的 Experience 计为使用；本轮没有 T3 记录产生该事件，导致 `experienceMatch=false`、`strictPass=false`。
   - 这是 `6311619` 新“presented ≠ used”归因链路在 T3 上的断点，需确认是严格归因预期还是实现问题。

2. **C0 的 Strict Pass 为 13/15**
   - `d4-01-approval-wait`、`d4-02-work-verification` 任务答案正确且 verifier 通过，但 `executionStatus=partial`、`terminationReason=tool_failure`、`toolFailures=1`，按新 `executionComplete` 口径不计 Strict Pass。

3. **T2 失败 2 例**
   - `d3-03-agent-lifecycle`：input 153 ≤ 512，output 75 > 64
   - `d5-01-round11-evidence`：input 187 ≤ 512，output 222 > 64
   - 均为 `bounded_model_token_limit_violation`。

## 原始结果文件

- `round12_f55223ab-5418-44d8-bb7d-3439e007f0da.json`
