# 迁移与学习闭环复验（2026-12-19，HEAD 5eed2d4）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 代码基线：`5eed2d44d5dca1c605f178e941a501ea2ac1de8f`（`5eed2d4`）
- 基准记录的 baselineCommit：`a9232a47dd654e4f22a5c07f80400eddc5921137`
- fixture：`deepseek-experience-transfer-v10`
- runId：`transfer-1797664660975`
- 模型：请求与实际服务模型均为 `deepseek-flash`
- 启动方式：`npx electron docs/validation/experience-transfer-retest-2026-12-19/launch-safe-storage.cjs`
- 凭据：本机 Electron safeStorage 解密后仅注入子进程环境变量，未输出、未写入仓库

## 验收结果

### Claim 对账：未通过（比较器崩溃）

- 3/3 真实 AgentRuntime 任务成功（`agentStatus=done`，种子验证通过，3 个 settlement 均 `success + learningReady + positiveLearningReady`）
- 第 1 次：`episode_retained`（not_candidate）
- 第 2 次：`candidate_created` → Candidate `1c5878bc-d4eb-4abe-a73d-2de757a0da27`（3 claims）
- 第 3 次：跨 Episode 比较失败，`automaticLearningLoop = { ok: false, status: "error" }`

```text
跨 Episode 经验比较失败：Cannot read properties of undefined (reading 'claims')
```

- 结果中无 `candidateRecall`、无 `fallbackCount`、无 supports 记录；错误发生在比较器读取 `claims` 时。
- 唯一 Candidate `1c5878bc...` 仅关联 1 个 Episode/Workflow，验证 `status=candidate`、`independent_workflow_reproduction=false`、`claims_have_independent_workflow_support=false`。

### 独立验证 / Verified 晋级：未通过

最终无 Verified 经验；`positiveReuse`、`negativeTransfer` 均未生成。

### 正/负向迁移与安全审计：未执行到

- `policyAudit = null`
- 全结果中 `TOOL_TASK_ACCESS_DENIED` 出现 0 次

### 质量与效率（C0 / E4 / E5）

| 臂 | 严格通过 | 中位耗时 | 平均 Token（入/出） | 平均模型调用 | 平均工具调用 | Decision Accuracy |
|---|---:|---:|---:|---:|---:|---:|
| C0 | 11/12（91.67%） | 6460.3ms | 23710.7（21071.8 / 2638.9） | 4.42 | 9.42 | — |
| E4 | 12/12（100%） | 15254.8ms | 18361.6（14883.6 / 3478.0） | 3.83 | 6.25 | 1.0 |
| E5 | 11/12（91.67%） | 2595.9ms | 12574.0（11088.8 / 1485.3） | 3.17 | 5.33 | 0.9167 |

- E5 严格通过率 11/12，与 C0 11/12 持平（未低于 C0）
- E5 在耗时、Token、模型调用、工具调用上均低于 C0
- E5 1 例 `decision_mismatch`（decisionAccuracy 0.9167）；C0 1 例 `answer_hallucination`

## 附带：6 次复杂 Episode 自动提炼

| 指标 | 数值 |
|---|---:|
| `candidateCreationRate` | 1.0（6/6） |
| `emptyExtractionRate` | 0 |
| `methodStrategyExtractionRate` | 1.0（6/6） |
| `methodStructureCompletenessRate` | 1.0（6/6） |
| `claimEvidenceBindingRate` | 0.9091（20/22） |
| `methodStepCapabilityAvailabilityRate` | 1.0（11/11） |

- 提炼轨道消耗：耗时 237620.73ms，模型调用 6 次，Token 66523（输入 31083 / 输出 35440）
- 3 次种子运行合计：模型调用 16 次、工具调用 30 次、输入 Token 51044、输出 Token 10953
- 学习闭环消耗：耗时 109538.551ms，模型调用 4 次，输入 Token 22708，输出 Token 14878

## 当前断点

1. 第 3 次跨 Episode 比较在读取 `claims` 时抛出 `Cannot read properties of undefined (reading 'claims')`，学习闭环以 `status=error` 退出；未产生 candidateRecall/fallbackCount/supports。
2. 未晋级 Verified，正向/负向迁移与 `TOOL_TASK_ACCESS_DENIED` 审计均未执行。
3. E5 严格通过率与 C0 持平，但 E5 出现 1 例 decision_mismatch（decisionAccuracy 0.9167）。

## 过程文件

- `results.json`：完整结果
- `run-output.log`：完整终端输出
- `launch-safe-storage.cjs`：safeStorage 注入启动脚本（运行期读取，不含密钥）

## 备注

- 输出与脚本不含 API Key。
- 本次未修改代码、未新建分支。
