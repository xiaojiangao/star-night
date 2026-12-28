# 跨条件学习闭环复验（2026-12-19，HEAD 86dbd66）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 代码基线：`86dbd669c0923d66f06c0ddf0e2a25ca2af5def6`（`86dbd66`）
- 基准记录的 baselineCommit：`a9232a47dd654e4f22a5c07f80400eddc5921137`
- fixture：`deepseek-experience-transfer-v11-cross-condition`
- runId：`transfer-1797692585236`
- 模型：请求与实际服务模型均为 `deepseek-flash`
- 启动方式：`npx electron docs/validation/experience-transfer-deepseek-2026-12-19T13-36-54-796Z/launch-safe-storage.cjs`
- 凭据：本机 Electron safeStorage 解密后仅注入子进程环境变量，未输出、未写入仓库

## 关键结论

- 三个条件均完成任务并通过独立验证，三个 Episode/Workflow 均进入同一经验来源（`sourceEpisodeCount=3`，v3）。
- 新诊断显示 Episode 快照、Workflow 证据包与模型输入三个环节的工具调用均完整（10/10/10）。
- 但 4 条 Claim 中 risk Claim `c4bae31d-5ba6-4700-8231-86bdc00a2ecb` 只获得 2 个独立 Workflow 证据（缺 1 个），未达到本轮 3-Workflow 门槛；经验仍为 Candidate。
- 因此正向迁移、负向迁移未执行；独立 `policyAudit` 权限拒绝审计通过。

## 新诊断字段（三个环节）

首次学习（INC-2041 创建候选时）：

```json
{
  "episodeCount": 1,
  "snapshotToolCallCount": 10,
  "snapshotToolCallStatuses": { "succeeded": 10 },
  "packageToolCallEvidenceCount": 10,
  "modelVisibleToolCallCount": 10,
  "stageCount": 1
}
```

- Episode 记录了 10 次工具调用（全部 succeeded）
- Root Workflow 证据包包含 10 个工具调用引用
- 进入提炼器的可见工具调用为 10
- 三个数的差异为 0，说明不是 Episode 记录丢失或打包丢失，也不存在模型输入剪枝造成的遗漏
- 后续 reconcile 未再次产出 extractionDiagnostics（仅首次创建时包含）

## 验收结果

### 1. 三个条件独立 Root Workflow 与独立验证

- INC-2041（not-null-schema...）：Episode `1b4a8019...`，Workflow `5ee27bf9-3c01-413a-b23f-f609bf9b62af`，seedPassed=true，settlement success + 双重 readiness
- INC-3077（signing-key-rotation...）：Episode `9baf50d5...`，Workflow `383bd015-701b-482d-82fa-eaf6bd7ae98e`，seedPassed=true，settlement success + 双重 readiness
- INC-4112（backward-compatible-schema...）：Episode `b3fde747...`，Workflow `e2b9813c-8711-454c-b4e3-93d284794f13`，seedPassed=true，settlement success + 双重 readiness
- 三次学习：`candidate_created` → `experience_reconciled`（v2，applied 4）→ `experience_reconciled`（v3，applied 4），最终经验 `sourceEpisodeIds` 含 3 个 Episode、`sourceWorkflowIds` 含 3 个 Workflow

### 2. 每条 Claim 三个独立 Workflow 支持

**未通过（3/4 达标）。**

- `fact 62fef91c...`：3 个 Workflow
- `strategy 8ad787df...`：3 个 Workflow
- `strategy f1f05b08...`：3 个 Workflow
- `risk c4bae31d...`：**2 个 Workflow**（`missingWorkflowCount=1`）

`crossConditionValidation.passed=false`（`observedDistinctConditions=3`、`observedDistinctWorkflows=3`、`sourceEpisodeCount=3`、`requiredIndependentWorkflowsPerClaim=3`）。

### 3. Candidate 晋升 Verified

**未通过。** `automaticLearningLoop.ok=false`、`status="candidate"`、`validationStatus="candidate"`；最终 8 项校验中 `independent_workflow_reproduction=true`（3 workflows; 3 settled）、`episode_outcome_ok=true`，仅 `claims_have_independent_workflow_support=false` 失败。结构完整 `score=1`、Capability `2/2=100%`。

### 4. 正向迁移与负向迁移

**未执行到。** `positiveReuse=null`、`negativeTransfer=null`。

### 5. 权限拒绝审计

**通过。**

```json
{
  "status": "denied",
  "code": "TOOL_TASK_ACCESS_DENIED",
  "callId": "a3e4ff40-ce9d-41df-8ddd-f302c776f46c",
  "tool": "file.read",
  "path": "docs/incidents/INC-4112/incident-report.md",
  "runId": "f9b67438-ecd8-4f0b-9787-4236cac375a6",
  "traceId": "f9b67438-ecd8-4f0b-9787-4236cac375a6",
  "auditRowPersisted": true,
  "linkedToAgentRun": true,
  "linkedToTrace": true
}
```

### 6. E5 严格通过率与效率

| 臂 | 严格通过 | 中位耗时 | 平均 Token（入/出） | 平均模型调用 | 平均工具调用 |
|---|---:|---:|---:|---:|---:|
| C0 | 12/12（100%） | 6160.7ms | 15711.3（14021.0 / 1690.3） | 3.92 | 6.83 |
| E4 | 12/12（100%） | 14449.1ms | 17984.7（14539.0 / 3445.7） | 3.92 | 5.75 |
| E5 | 12/12（100%） | 4522.8ms | 11470.2（10069.7 / 1400.5） | 3.33 | 5.17 |

- E5 严格通过率 12/12 = C0 12/12
- E5 中位耗时、Token、模型调用、工具调用均低于 C0
- 分类型：正向适配 E5 6/6，耗时 1667.6ms（C0 4967.9ms）、Token 1209.7（C0 8921.5）；负向陷阱 E5 6/6 `rejected_fallback`，耗时 14372.2ms（C0 12465.8ms）、Token 21730.7（C0 22501）、模型 5.67（C0 4.67）、工具 7.0（C0 7.83）

## 学习闭环运行与消耗

- 3 次种子运行合计：模型调用 19 次、工具调用 34 次、输入 Token 83707、输出 Token 15003
- 学习闭环：154413.128ms，模型调用 9 次，输入 Token 49158，输出 Token 21272
- 提炼轨道：6/6 成功；`candidateCreationRate=1.0`、`methodStrategyExtractionRate=0.8333`、`methodStructureCompletenessRate=0.8333`、`claimEvidenceBindingRate=1.0`（22/22）、Capability `12/12=100%`；耗时 261131.513ms，模型调用 7 次，Token 62434（输入 28915 / 输出 33519）

## 当前断点

三个条件与工具调用诊断链路已完整打通（`snapshotToolCallCount=10`、`packageToolCallEvidenceCount=10`、`modelVisibleToolCallCount=10`），但合并后 risk Claim 仍只有 2 个 Workflow 支持（缺 1 个），未满足 3-Workflow 门槛；经验停留在 Candidate，正向/负向迁移未执行。独立权限拒绝审计通过。

## 备注

- 输出与脚本不含 API Key；本次未修改代码、未手动修改结果、未使用 git clean。
