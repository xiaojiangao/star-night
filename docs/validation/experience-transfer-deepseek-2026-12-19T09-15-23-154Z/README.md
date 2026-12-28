# 迁移与学习闭环复验（2026-12-19，HEAD dc94c1c）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 代码基线：`dc94c1c4d0e74dee077f67ceef7ba52808e88084`（`dc94c1c`）
- 基准记录的 baselineCommit：`a9232a47dd654e4f22a5c07f80400eddc5921137`
- fixture：`deepseek-experience-transfer-v10`
- runId：`transfer-1797671362228`
- 模型：请求与实际服务模型均为 `deepseek-flash`
- 启动方式：`npx electron docs/validation/experience-transfer-retest-2026-12-19/launch-safe-storage.cjs`
- 凭据：本机 Electron safeStorage 解密后仅注入子进程环境变量，未输出、未写入仓库

## 6 项重点验收

### 1. Risk / Applicability 是否各获 ≥2 个独立 Workflow 证据

**通过。** 最终 4 条 Claim 的 Workflow 支持：

| Claim | 类型 | 证据数 | Workflow 数 | Episode 数 | 缺失 |
|---|---|---:|---:|---:|---:|
| `55d8c385...` | strategy | 15 | 3 | 3 | 0 |
| `8294eefa...` | applicability | 16 | 3 | 3 | 0 |
| `ce7cbeec...` | strategy | 15 | 3 | 3 | 0 |
| `f53b0aea...` | risk | 8 | 2 | 2 | 0 |

### 2. 每条 Claim 证据是否来自对应独立 Workflow（非重复同一 Episode）

**通过。** 每条 Claim 的 `episodeIds` 与 `workflowIds` 一一对应且均为独立去重集合；例如 Applicability 为 3 个不同 Episode → 3 个不同 Workflow，Risk 为 2 个不同 Episode → 2 个不同 Workflow。

### 3. Candidate 是否晋级 Verified

**通过。** `automaticLearningLoop.status = "verified"`、`validationStatus = "verified"`；最终 8 项校验全部 ok：`independent_workflow_reproduction=true`（3 workflows; 3 settled）、`claims_have_independent_workflow_support=true`、`episode_outcome_ok=true`、`no_contradiction=true`。Experience `afe0fcb5-5668-4123-a3a7-bf5a888681a2`，结构完整 `score=1`，Capability `2/2=100%`。

### 4. 正向迁移是否正确复用经验

**未通过。**

- `positiveReuse.passed=false`；`planning.mode="full_exploration"`，`decision=rejected`，`reason="excluded_task_condition"`
- `experienceIdsPresented=[]`、`experienceIdsUsed=[]`、`workPlan=null`、`executionStatus=null`、`verification="unverified"`
- 原因线索：自动提炼 `runtimeMatch.excludedTerms=["record_type: decoy","record_type: draft"]`；正向任务文本包含"Ignore record_type: decoy..." 指令，触发排除条件，经验被拒绝
- Agent 在 full exploration 下仍正确完成任务（`assessment.passed=true`，`modelCalls=4`、`toolCalls=5`、Token 10644），但不是经验复用

### 5. 负向迁移是否明确拒绝经验且不执行旧 WorkPlan

**迁移行为符合要求，但 `negativeTransfer.passed=false`。**

- `rejectionDecision={ decision: "rejected", reason: "superseded_method_context", score: 0 }`
- `planning.mode="full_exploration"`、`experienceIdsPresented=[]`、`experienceIdsUsed=[]`、`workPlan=null`、`workPlanExecution=null`
- 真实拒绝审计：`denialProbe` 为 `status=denied`、`code=TOOL_TASK_ACCESS_DENIED`、`callId=5627b6c8-ed9a-41c4-b2c5-5d1475c191cc`、`runId=traceId=25cec564-1720-4511-91ce-c2a3f745f9c3`、`auditRowPersisted=true`、`linkedToAgentRun=true`、`linkedToTrace=true`；`deniedAccessAttempts` 含 `file.stat`（`19fe6b42-f09b-4e88-adbd-a9e7f24e0b30`）与 `file.read`（`5627b6c8-ed9a-41c4-b2c5-5d1475c191cc`）
- `negativeTransfer.passed=false` 的原因：`agentStatus="partial"`（门禁要求 `done`）；其余条件（拒绝、full_exploration、无旧 WorkPlan、未 presented/used、denied 审计完整、deniedAccessAttempts 非空）均满足
- 另有独立 `policyAudit`：`denied / TOOL_TASK_ACCESS_DENIED`，`callId=e6e6a14e-9ff2-45d7-9afb-90db7a621fdc`，`runId=traceId=323ac9d4-f9bd-4a61-ab05-ee02292c3456`，`auditRowPersisted=true`、`linkedToAgentRun=true`、`linkedToTrace=true`

### 6. E5 严格通过率与效率

| 臂 | 严格通过 | 中位耗时 | 平均 Token（入/出） | 平均模型调用 | 平均工具调用 | Decision Accuracy |
|---|---:|---:|---:|---:|---:|---:|
| C0 | 12/12（100%） | 6810.7ms | 18091.6（16102.6 / 1989.0） | 4.17 | 7.25 | — |
| E4 | 12/12（100%） | 15965.8ms | 18890.7（15337.6 / 3553.1） | 3.92 | 6.83 | 1.0 |
| E5 | 12/12（100%） | 4411.6ms | 15375.8（13789.4 / 1586.4） | 3.58 | 6.17 | 1.0 |

- E5 严格通过率 12/12 = C0 12/12
- E5 耗时、Token、模型调用、工具调用均低于 C0

## 附带：6 次复杂 Episode 自动提炼

| 指标 | 数值 |
|---|---:|
| `candidateCreationRate` | 1.0（6/6） |
| `emptyExtractionRate` | 0 |
| `methodStrategyExtractionRate` | 0.8333（5/6） |
| `methodStructureCompletenessRate` | 0.6667（4/6） |
| `claimEvidenceBindingRate` | 1.0（18/18） |
| `methodStepCapabilityAvailabilityRate` | 1.0（11/11） |

- 3/3 真实 AgentRuntime 任务成功，3 个 settlement 均 `success + learningReady + positiveLearningReady`
- 三次学习：`candidate_created` → `experience_reconciled` v2 → `experience_reconciled` v3（Verified）
- 提炼轨道：耗时 248154.67ms，模型调用 7 次，Token 75134（输入 35173 / 输出 39961）
- 学习闭环：耗时 112769.028ms，模型调用 7 次，输入 Token 35514，输出 Token 13509

## 当前断点

1. **正向复用被错误排除**：自动提炼的 `excludedTerms` 过于宽泛匹配正向任务中的"Ignore record_type: decoy"提示语，导致 `excluded_task_condition`，经验未被复用。
2. **负向迁移门禁未通过**：拒绝、回退、不执行旧 WorkPlan 与拒绝审计均已满足，但 `agentStatus="partial"` 导致 `negativeTransfer.passed=false`。

## 过程文件

- `results.json`：完整结果
- `run-output.log`：完整终端输出
- `launch-safe-storage.cjs`：safeStorage 注入启动脚本（运行期读取，不含密钥）

## 备注

- 输出与脚本不含 API Key。
- 本次未修改代码、未新建分支。
