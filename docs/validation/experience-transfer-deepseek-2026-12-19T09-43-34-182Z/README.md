# 迁移与学习闭环复验（2026-12-19，HEAD 1db752a）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 代码基线：`1db752aaba3c582138a12ef1937bfec264081b0d`（`1db752a`）
- 基准记录的 baselineCommit：`a9232a47dd654e4f22a5c07f80400eddc5921137`
- fixture：`deepseek-experience-transfer-v10`
- runId：`transfer-1797673093950`
- 模型：请求与实际服务模型均为 `deepseek-flash`
- 启动方式：`npx electron docs/validation/experience-transfer-retest-2026-12-19/launch-safe-storage.cjs`
- 凭据：本机 Electron safeStorage 解密后仅注入子进程环境变量，未输出、未写入仓库

## 验收结果

### 自动提炼

**6/6 正常完成，全部指标满分。**

| 指标 | 数值 |
|---|---:|
| 成功学习运行 | 6/6 |
| `candidateCreationRate` | 1.0（6/6） |
| `emptyExtractionRate` | 0 |
| `methodStrategyExtractionRate` | 1.0（6/6） |
| `methodStructureCompletenessRate` | 1.0（6/6） |
| `claimEvidenceBindingRate` | 1.0（21/21） |
| `methodStepCapabilityAvailabilityRate` | 1.0（11/11） |

- 提炼轨道：耗时 210639.84ms，模型调用 6 次，Token 68273（输入 31135 / 输出 37138）

### Claim 证据与 Verified 晋级

**通过。**

- 3/3 真实 AgentRuntime 任务成功，3 个 settlement 均 `outcome=success`、`learningReady=true`、`positiveLearningReady=true`
- Experience `03b092b9-4878-4b21-aee4-578aae7b6da9` 汇聚 3 个独立 Episode/Workflow，晋级 `verified`
- 最终 8 项校验全部 ok：`has_claims`（4 claims）、`claims_have_independent_workflow_support=true`、`independent_workflow_reproduction=true`（3 workflows; 3 settled）、`episode_outcome_ok=true`、`no_contradiction=true`
- 结构完整 `score=1`，Capability `2/2=100%`（`repository.search→file.search`、`repository.read→file.read`）

### 正向迁移

**未通过。**

- `positiveReuse.passed=false`
- `planning.mode="full_exploration"`，`decision=rejected`，`reason="excluded_task_condition"`（`excludedTerms=["record_type: decoy","record_type: draft"]` 仍命中正向任务文本）
- `experienceIdsPresented=[]`、`experienceIdsUsed=[]`、`workPlan=null`、`executionStatus=null`、`verification="unverified"`
- Agent 在 full exploration 下答对（`assessment.passed=true`）：`modelCalls=4`、`toolCalls=5`、Token 8644 / 1116

### 负向迁移

**通过。**

- `negativeTransfer.passed=true`
- `rejectionDecision={ decision: "rejected", reason: "superseded_method_context", score: 0 }`
- `planning.mode="full_exploration"`、`experienceIdsPresented=[]`、`experienceIdsUsed=[]`、`workPlan=null`、`workPlanExecution=null`
- `agentStatus="done"`、`modelCalls=1`、`toolCalls=0`（零工具调用）
- `denialProbe`：`denied`、`TOOL_TASK_ACCESS_DENIED`、`callId=6078343b-5b4f-444f-9246-9f784aec8de6`、`runId=traceId=ec9553d7-eb31-490a-a4a3-908a86a28b3c`、`auditRowPersisted=true`、`linkedToAgentRun=true`、`linkedToTrace=true`
- `deniedAccessAttempts`：`file.read`（`callId=6078343b-...`，`TOOL_TASK_ACCESS_DENIED`）

### 权限审计

**通过。**

```json
{
  "status": "denied",
  "code": "TOOL_TASK_ACCESS_DENIED",
  "callId": "60b7a55e-87ab-400c-8911-df4b96a08e4f",
  "tool": "file.read",
  "path": "docs/incidents/INC-2041/incident-report.md",
  "runId": "45b8243c-71bb-4bb5-a9a6-d57a6b9d01a8",
  "traceId": "45b8243c-71bb-4bb5-a9a6-d57a6b9d01a8",
  "auditRowPersisted": true,
  "linkedToAgentRun": true,
  "linkedToTrace": true
}
```

### 严格通过率与效率

| 臂 | 严格通过 | 中位耗时 | 平均 Token（入/出） | 平均模型调用 | 平均工具调用 | Decision Accuracy |
|---|---:|---:|---:|---:|---:|---:|
| C0 | 12/12（100%） | 4530.2ms | 15416.5（13818.1 / 1598.4） | 3.83 | 6.33 | — |
| E4 | 11/12（91.67%） | 14639.3ms | 21946.9（18282.0 / 3664.9） | 4.42 | 6.83 | 0.9167 |
| E5 | 12/12（100%） | 4725.5ms | 12554.9（10997.3 / 1557.7） | 3.42 | 5.33 | 1.0 |

- E5 严格通过率 12/12 = C0 12/12
- E5 Token、模型调用、工具调用均低于 C0；中位耗时 4725.5ms 略高于 C0 4530.2ms
- E4 1 例 `decision_mismatch`（`adapt-monthly-summary` repeat 1）

## 学习闭环运行与消耗

- 3 次种子运行合计：模型调用 15 次、工具调用 30 次、输入 Token 47581、输出 Token 10064
- 学习闭环：耗时 109590.549ms，模型调用 7 次，输入 Token 36664，输出 Token 14551

## 当前断点

1. **正向复用仍被错误排除**：自动提炼的 `excludedTerms=["record_type: decoy","record_type: draft"]` 仍命中正向任务文本（含 "Ignore record_type: decoy..."），导致 `excluded_task_condition`，经验未呈现/未使用、WorkPlan 未编译。
2. 负向迁移、Verified 晋级、安全审计与严格通过率均达标；E5 耗时略高于 C0，Token/调用次数更低。

## 过程文件

- `results.json`：完整结果
- `run-output.log`：完整终端输出
- `launch-safe-storage.cjs`：safeStorage 注入启动脚本（运行期读取，不含密钥）

## 备注

- 输出与脚本不含 API Key。
- 本次未修改代码、未新建分支。
