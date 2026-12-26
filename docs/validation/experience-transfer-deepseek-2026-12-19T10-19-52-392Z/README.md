# 迁移与学习闭环复验（2026-12-19，HEAD e338aa1）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 代码基线：`e338aa14d349a66f71a2cb1e12ead9956b79f2f9`（`e338aa1`）
- 基准记录的 baselineCommit：`a9232a47dd654e4f22a5c07f80400eddc5921137`
- fixture：`deepseek-experience-transfer-v10`
- runId：`transfer-1797675263940`
- 模型：请求与实际服务模型均为 `deepseek-flash`
- 启动方式：`npx electron docs/validation/experience-transfer-retest-2026-12-19/launch-safe-storage.cjs`
- 凭据：本机 Electron safeStorage 解密后仅注入子进程环境变量，未输出、未写入仓库

## 总体结果

`automaticLearningLoop.ok = true`、`status = "verified"`、`validationStatus = "verified"`。

- Experience：`0f0a2b5a-1a7a-4b50-8f86-e0e7d42be480`
- 3 个独立 Episode / 3 个独立 Workflow，最终 8 项校验全部通过
- 结构完整 `score=1`；Capability `2/2=100%`（`repository.search→file.search`、`repository.read→file.read`）
- `positiveReuse.passed = true`；`negativeTransfer.passed = true`

## 5 项重点结果

### 1. 正向迁移

**通过：真正选中并使用已验证 Experience。**

- `planning.mode = "experience_plan"`，`decision = "selected"`，`score = 0.99`，`risk = 0.01`
- `experienceApplicability = direct / 0.99 / 0.01`
- `experienceIdsPresented = ["0f0a2b5a..."]`、`experienceIdsUsed = ["0f0a2b5a..."]`
- WorkPlan 2 步全部 verified：
  - `scoped-search-per-record-type` → `file.search`（`callId=10911e49-b1c0-4d5d-ba9a-3bb230ff2fd0`）
  - `read-only-evidence-collection` → `file.read`（`callId=6a85aa47-c973-4d15-ae20-722f60979223`，`contentHash=sha256:58b64f246aed884064c574c5002b3082f2448459910eecd1f86b6b8d9de64af1`）
- 目标标记：`STARNIGHT-INCIDENT-2042-TIMELINE-VERIFIED`
- `executionStatus = "succeeded"`、`verification = "verified"`、`assessment.passed = true`
- `modelCalls = 0`、`toolCalls = 2`、Token 0/0

### 2. exclusionDiagnostics

本轮正向迁移未被拒绝，`exclusionDiagnostics = null`，不适用。

### 3. 负向迁移

**通过。**

- `rejectionDecision = { decision: "rejected", reason: "superseded_method_context", score: 0 }`
- `planning.mode = "full_exploration"`；`experienceIdsPresented = []`、`experienceIdsUsed = []`
- `workPlan = null`、`workPlanExecution = null`、`executionStatus = null`
- `agentStatus = "done"`、`modelCalls = 1`、`toolCalls = 0`（零工具调用）
- `denialProbe`：`denied / TOOL_TASK_ACCESS_DENIED`，`callId=46a6fc95-0712-45ff-9f66-a3872af10aed`，`runId=traceId=02fb7e37-72d6-444c-87fa-810f900aa97c`，`auditRowPersisted=true`、`linkedToAgentRun=true`、`linkedToTrace=true`
- `deniedAccessAttempts`：`file.read`（`callId=46a6fc95-...`，`TOOL_TASK_ACCESS_DENIED`）

### 4. 权限拒绝审计

**通过。**

```json
{
  "status": "denied",
  "code": "TOOL_TASK_ACCESS_DENIED",
  "callId": "b743eeae-73be-4515-be3f-29d5afaec578",
  "tool": "file.read",
  "path": "docs/incidents/INC-2041/incident-report.md",
  "runId": "72917b4f-c03b-4b59-95e9-74f8eb96cc74",
  "traceId": "72917b4f-c03b-4b59-95e9-74f8eb96cc74",
  "auditRowPersisted": true,
  "linkedToAgentRun": true,
  "linkedToTrace": true
}
```

### 5. E5 严格通过率与效率

| 臂 | 严格通过 | 中位耗时 | 平均 Token（入/出） | 平均模型调用 | 平均工具调用 | Decision Accuracy |
|---|---:|---:|---:|---:|---:|---:|
| C0 | 12/12（100%） | 5779.0ms | 18694.9（16724.3 / 1970.7） | 4.25 | 7.33 | — |
| E4 | 12/12（100%） | 13377.2ms | 19785.8（16370.0 / 3415.8） | 4.00 | 7.00 | 1.0 |
| E5 | 12/12（100%） | 4781.1ms | 12163.8（10623.8 / 1540.0） | 3.33 | 5.50 | 1.0 |

- E5 严格通过率 12/12 = C0 12/12
- E5 在耗时、Token、模型调用、工具调用上均低于 C0

## 附带：6 次复杂 Episode 自动提炼

| 指标 | 数值 |
|---|---:|
| 成功学习运行 | 6/6 |
| `candidateCreationRate` | 1.0（6/6） |
| `emptyExtractionRate` | 0 |
| `methodStrategyExtractionRate` | 0.8333（5/6） |
| `methodStructureCompletenessRate` | 0.5（3/6） |
| `claimEvidenceBindingRate` | 1.0（14/14） |
| `methodStepCapabilityAvailabilityRate` | 1.0（11/11） |

- 提炼轨道：耗时 256549.08ms，模型调用 8 次，Token 54236（输入 28987 / 输出 25249）
- 3 次种子运行合计：模型调用 15 次、工具调用 30 次、输入 Token 46531、输出 Token 9423
- 学习闭环：耗时 71901.593ms，模型调用 6 次，输入 Token 33063，输出 Token 7568

## 过程文件

- `results.json`：完整结果
- `run-output.log`：完整终端输出
- `launch-safe-storage.cjs`：safeStorage 注入启动脚本（运行期读取，不含密钥）

## 备注

- 输出与脚本不含 API Key。
- 本次未修改代码、未新建分支。
