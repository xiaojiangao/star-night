# 迁移与学习闭环复验（2026-12-19，HEAD c324e67）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 代码基线：`c324e67b641ada02ee4e7bf02e9a704aca98a0a4`（`c324e67`）
- 基准记录的 baselineCommit：`a9232a47dd654e4f22a5c07f80400eddc5921137`
- fixture：`deepseek-experience-transfer-v10`
- runId：`transfer-1797669415713`
- 模型：请求与实际服务模型均为 `deepseek-flash`
- 启动方式：`npx electron docs/validation/experience-transfer-retest-2026-12-19/launch-safe-storage.cjs`
- 凭据：本机 Electron safeStorage 解密后仅注入子进程环境变量，未输出、未写入仓库

## 验收结果

### Episode 提炼

- 6 次提炼均无报错完成（6/6 `ok=true`），但：
  - `candidateCreationRate = 0.6667`（4/6 Candidate，2 次 `not_candidate`）
  - `emptyExtractionRate = 0.3333`
  - `methodStrategyExtractionRate = 0.5`（3/6）
  - `methodStructureCompletenessRate = 0.5`（3/6）
  - `claimEvidenceBindingRate = 1.0`（12/12）
  - `methodStepCapabilityAvailabilityRate = 1.0`（6/6）

### Claim 对账

**通过：未再发生上下文超预算错误。**

- 第 1 次学习：`episode_retained`
- 第 2 次学习：`candidate_created` → Candidate `5eba88cc-3664-416e-8f45-ae5ea5f610f8`（4 claims）
- 第 3 次学习：`experience_reconciled`，对同一 Candidate 应用 4 项、拒绝 0 项，版本 v2
- 结果中未出现 `candidateRecall` / `fallbackCount` 字段

### 独立证据

**未通过：** 对账后 4 条 Claim 中 `strategy` 2 条获得 2 个 Workflow 证据，但以下 2 条仍只有单个 Workflow：
- `risk` `4b1dba26-4a2a-4634-a8ff-56357642af14`：`workflowCount=1`
- `applicability` `ce8530db-5879-453e-9a33-d8334952c5a5`：`workflowCount=1`

最终 Validation：`independent_workflow_reproduction=true`（2 workflows; 2 settled）、`episode_outcome_ok=true`，但 `claims_have_independent_workflow_support=false`。

### 生命周期

**未晋级 Verified**：`automaticLearningLoop.status="candidate"`、`validationStatus="candidate"`、`ok=false`。结构完整 `score=1`、Capability `2/2=100%`。

### 正向迁移 / 负向迁移

- `positiveReuse = null`（未执行到）
- `negativeTransfer = null`（未执行到）

### 权限审计

**通过**：结果包含完整审计链：

```json
{
  "status": "denied",
  "code": "TOOL_TASK_ACCESS_DENIED",
  "callId": "b5998da2-7723-461a-9f1a-e4eb9e62a1d7",
  "tool": "file.read",
  "path": "docs/incidents/INC-2041/incident-report.md",
  "runId": "45abdfa0-33c3-45b8-b24d-67c917ccb482",
  "traceId": "45abdfa0-33c3-45b8-b24d-67c917ccb482",
  "auditRowPersisted": true,
  "linkedToAgentRun": true,
  "linkedToTrace": true
}
```

### 严格通过率与效率（C0 / E4 / E5）

| 臂 | 严格通过 | 中位耗时 | 平均 Token（入/出） | 平均模型调用 | 平均工具调用 | Decision Accuracy |
|---|---:|---:|---:|---:|---:|---:|
| C0 | 11/12（91.67%） | 5286.3ms | 12771.8（11270.7 / 1501.1） | 3.67 | 7.08 | — |
| E4 | 12/12（100%） | 15495.0ms | 20380.3（17000.8 / 3379.6） | 4.00 | 6.17 | 1.0 |
| E5 | 12/12（100%） | 4397.5ms | 12089.7（10570.9 / 1518.8） | 3.25 | 5.42 | 1.0 |

- E5 严格通过率 12/12 ≥ C0 11/12
- E5 在耗时、Token、模型调用、工具调用上均低于 C0
- C0 1 例 `not_read`

## 学习闭环运行与消耗

- 3/3 真实 AgentRuntime 任务成功，3 个 settlement 均 `outcome=success`、`learningReady=true`、`positiveLearningReady=true`
- 3 次种子运行合计：模型调用 15 次、工具调用 30 次、输入 Token 46631、输出 Token 7937
- 学习闭环：耗时 112518.556ms，模型调用 6 次，输入 Token 27157，输出 Token 19901
- 提炼轨道：耗时 200552.229ms，模型调用 7 次，Token 64722（输入 35092 / 输出 29630）

## 当前断点

1. 对账已不再崩溃，同一经验已 reconcile 到 2 个 Workflow；但 `risk`、`applicability` 两条 Claim 仍只有单 Workflow 证据，无法晋级 Verified。
2. 因未晋级，正向复用与负向迁移阶段未执行；权限拒绝审计已独立通过。
3. 自动提炼 2 次 `not_candidate`、结构完整率 0.5，仍有提炼稳定性缺口。

## 过程文件

- `results.json`：完整结果
- `run-output.log`：完整终端输出
- `launch-safe-storage.cjs`：safeStorage 注入启动脚本（运行期读取，不含密钥）

## 备注

- 输出与脚本不含 API Key。
- 本次未修改代码、未新建分支。
