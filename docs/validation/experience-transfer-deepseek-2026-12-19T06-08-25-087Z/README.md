# 迁移与学习闭环复验（2026-12-19，HEAD f0f01fb）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 代码基线：`f0f01fb8dc0df3eabcbc7cbe0f96dcf1f2c7d009`（`f0f01fb`）
- 基准记录的 baselineCommit：`a9232a47dd654e4f22a5c07f80400eddc5921137`
- fixture：`deepseek-experience-transfer-v10`
- runId：`transfer-1797660187585`
- 模型：请求与实际服务模型均为 `deepseek-flash`
- 启动方式：`npx electron docs/validation/experience-transfer-retest-2026-12-19/launch-safe-storage.cjs`
- 凭据：本机 Electron safeStorage 解密后仅注入子进程环境变量，未输出、未写入仓库

## 4 项重点验收

### 1. 候选是否真正合并

**未通过：跨 Episode 比较失败，未产生 `candidateRecall/fallbackCount` 或 supports。**

- 3 次真实 AgentRuntime 任务全部成功（`agentStatus=done`，种子验证通过，3 个 settlement 均 `success + learningReady + positiveLearningReady`）
- 学习结果：
  - 第 1 次：`episode_retained`（`not_candidate`）
  - 第 2 次：`candidate_created`，Candidate `c7c38ddf-41ac-448e-8c43-1f5d49402cae`（4 claims）
  - 第 3 次：学习运行抛出错误，`automaticLearningLoop = { ok: false, status: "error" }`
- 错误：

```text
跨 Episode 经验比较失败：模型比较器重试后仍遗漏既有 Claim：6827abb4-c7fa-40f4-ae40-f14051c14bb5, bbd304cd-dc12-47d3-8a44-01f28d8a09ec
```

- 结果中无 `candidateRecall` 字段、无 `fallbackCount`、无针对原 Candidate 的 `supports` 记录（第 3 次比较失败，未生成 learningResult）。

### 2. 是否晋级 Verified

**未执行到 / 未通过。** 学习闭环在第 3 次比较阶段失败；唯一 Candidate `c7c38ddf...` 仅关联 1 个 Episode/Workflow，验证记录 `status=candidate`，`independent_workflow_reproduction=false`、`claims_have_independent_workflow_support=false`。

### 3. 迁移是否真实发生

**未执行到。** `automaticLearningLoop` 错误退出，结果中没有 `positiveReuse`、`negativeTransfer`、`policyAudit` 字段；无正向复用、无负向拒绝、无 `TOOL_TASK_ACCESS_DENIED` 记录。

### 4. 整体效果（C0 / E4 / E5）

| 臂 | 严格通过 | 中位耗时 | 平均 Token（入/出） | 平均模型调用 | 平均工具调用 | Decision Accuracy |
|---|---:|---:|---:|---:|---:|---:|
| C0 | 12/12（100%） | 5485.6ms | 13353.6（11750.7 / 1602.9） | 3.92 | 6.25 | — |
| E4 | 12/12（100%） | 17361.0ms | 22534.8（18594.8 / 3939.9） | 4.17 | 7.00 | 1.0 |
| E5 | 11/12（91.67%） | 4551.2ms | 15004.2（13264.6 / 1739.6） | 3.67 | 7.17 | 1.0 |

- E5 严格通过率 11/12，**低于 C0 的 12/12**（1 例 `answer_hallucination`）
- E5 耗时与模型调用低于 C0，但 Token（15004.2）与工具调用（7.17）高于 C0（13353.6 / 6.25）

## 6 次复杂 Episode 自动提炼（附带数据）

| 指标 | 数值 |
|---|---:|
| `candidateCreationRate` | 0.8333（5/6） |
| `emptyExtractionRate` | 0.1667 |
| `methodStrategyExtractionRate` | 0.6667（4/6） |
| `methodStructureCompletenessRate` | 0.5（3/6） |
| `claimEvidenceBindingRate` | 1.0（11/11） |
| `methodStepCapabilityAvailabilityRate` | 1.0（8/8） |

- 提炼轨道消耗：耗时 214642.47ms，模型调用 8 次，Token 72639（输入 38829 / 输出 33810）
- 3 次真实 AgentRuntime 种子合计：模型调用 14 次、工具调用 30 次、输入 Token 41769、输出 Token 9447
- 学习闭环消耗：耗时 102857.351ms，模型调用 4 次，输入 Token 24707，输出 Token 13825

## 当前断点

1. 跨 Episode 经验比较器重试后仍遗漏既有 Claim（`6827abb4...`、`bbd304cd...`），学习闭环以 `status=error` 退出，未产生 candidateRecall/fallbackCount/supports。
2. 因比较失败，经验未晋级 Verified，正向/负向迁移与 `policyAudit` 均未执行。
3. E5 严格通过率 11/12 低于 C0 12/12。

## 过程文件

- `results.json`：完整结果
- `run-output.log`：完整终端输出
- `launch-safe-storage.cjs`：safeStorage 注入启动脚本（运行期读取，不含密钥）

## 备注

- 输出与脚本不含 API Key。
- 本次未修改代码、未新建分支。
