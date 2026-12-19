# 迁移与学习闭环复验（2026-12-19，HEAD 78b90ac）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 代码基线：`78b90acc7c59a364d3e69e8d8cac1bb988df43a5`（`78b90ac`）
- 基准记录的 baselineCommit：`a9232a47dd654e4f22a5c07f80400eddc5921137`
- fixture：`deepseek-experience-transfer-v10`
- runId：`transfer-1797666739287`
- 模型：请求与实际服务模型均为 `deepseek-flash`
- 启动方式：`npx electron docs/validation/experience-transfer-retest-2026-12-19/launch-safe-storage.cjs`
- 凭据：本机 Electron safeStorage 解密后仅注入子进程环境变量，未输出、未写入仓库

## 验收结果

### 跨 Episode 对账：失败（比较补漏上下文超预算）

- 3/3 真实 AgentRuntime 任务成功（`agentStatus=done`，种子验证通过，3 个 settlement 均 `success + learningReady + positiveLearningReady`）
- 第 1 次：`episode_retained`（not_candidate）
- 第 2 次：`candidate_created` → Candidate `f4a35e56-db1f-4160-851a-b64cf43bb86c`（4 claims）
- 第 3 次：跨 Episode 比较失败，`automaticLearningLoop = { ok: false, status: "error" }`

```text
跨 Episode 经验比较失败：跨 Episode 比较补漏上下文仍超过预算；未发送被截断的 Claim 数据。
```

- 结果中无 `candidateRecall`、`fallbackCount`、supports 记录（全结果均为 0 次出现）。
- 唯一 Candidate `f4a35e56...` 仅关联 1 个 Episode/Workflow，验证 `status=candidate`、`independent_workflow_reproduction=false`、`claims_have_independent_workflow_support=false`。

### 独立复现 / Verified 晋级：未通过

最终无 Verified 经验；`positiveReuse`、`negativeTransfer` 未生成。

### 正向/负向迁移与安全审计：未执行到

- `policyAudit = null`
- 全结果中 `TOOL_TASK_ACCESS_DENIED` 出现 0 次

### 自动提炼（6 次复杂 Episode）

| 指标 | 数值 |
|---|---:|
| 成功学习运行 | 5/6 |
| `candidateCreationRate` | 0.6667（4/6） |
| `emptyExtractionRate` | 0.1667 |
| `methodStrategyExtractionRate` | 0.5（3/6） |
| `methodStructureCompletenessRate` | 0.5（3/6） |
| `claimEvidenceBindingRate` | 1.0（12/12） |
| `methodStepCapabilityAvailabilityRate` | 1.0（6/6） |

- 失败样本：1 次错误 `未知 claimType：undefined`，1 次 `not_candidate`
- 提炼轨道消耗：耗时 223202.13ms，模型调用 8 次，Token 45948（输入 28489 / 输出 17459）

### 质量与效率（C0 / E4 / E5）

| 臂 | 严格通过 | 中位耗时 | 平均 Token（入/出） | 平均模型调用 | 平均工具调用 | Decision Accuracy |
|---|---:|---:|---:|---:|---:|---:|
| C0 | 12/12（100%） | 5981.2ms | 16722.3（14863.5 / 1858.8） | 4.08 | 6.92 | — |
| E4 | 12/12（100%） | 16654.2ms | 20900.4（16511.3 / 4389.2） | 4.08 | 6.08 | 1.0 |
| E5 | 12/12（100%） | 6260.4ms | 17002.0（15042.3 / 1959.7） | 3.83 | 7.00 | 1.0 |

- E5 严格通过率 12/12，与 C0 12/12 持平（未低于 C0）
- E5 模型调用略低于 C0（3.83 vs 4.08），但中位耗时（6260.4 vs 5981.2ms）、Token（17002.0 vs 16722.3）和工具调用（7.00 vs 6.92）略高，不能视为效率收益
- E4 严格通过 12/12，中位耗时 16654.2ms 明显高于 C0

## 学习闭环运行与消耗

- 3 次种子运行合计：模型调用 19 次、工具调用 30 次、输入 Token 62069、输出 Token 10597
- 学习闭环：耗时 119949.759ms，模型调用 4 次，输入 Token 16703，输出 Token 10613

## 当前断点

1. 第 3 次跨 Episode 比较的补漏上下文仍超过预算，比较器拒绝发送被截断的 Claim 数据，学习闭环以 `status=error` 退出；未产生 candidateRecall/fallbackCount/supports。
2. 未晋级 Verified，正向/负向迁移与 `TOOL_TASK_ACCESS_DENIED` 审计均未执行。
3. 提炼轨道 5/6 成功，1 次 `未知 claimType：undefined`；结构完整率与方法策略提取率均为 0.5。

## 过程文件

- `results.json`：完整结果
- `run-output.log`：完整终端输出
- `launch-safe-storage.cjs`：safeStorage 注入启动脚本（运行期读取，不含密钥）

## 备注

- 输出与脚本不含 API Key。
- 本次未修改代码、未新建分支。
