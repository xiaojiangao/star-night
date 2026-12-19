# 迁移复验实验（2026-12-19，HEAD 4837ab7）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 代码基线：`4837ab759d551762059b9ce60d79fd3e6b1ee748`（`4837ab7`）
- 基准记录的 baselineCommit：`a9232a47dd654e4f22a5c07f80400eddc5921137`
- fixture：`deepseek-experience-transfer-v10`
- runId：`transfer-1797648125852`
- 模型：请求与实际服务模型均为 `deepseek-flash`
- 启动方式：`npx electron docs/validation/experience-transfer-retest-2026-12-19/launch-safe-storage.cjs`
- 凭据：本机 Electron safeStorage 解密后仅注入子进程环境变量，未输出、未写入仓库

## 6 次复杂 Episode 自动提炼

| 指标 | 数值 |
|---|---:|
| 成功学习运行 | 6/6 |
| `candidateCreationRate` | 1.0（6/6） |
| `methodStrategyExtractionRate` | 1.0（6/6） |
| `methodStructureCompletenessRate` | 0.5（3/6） |
| `claimEvidenceBindingRate` | 0.64（16/25） |
| `methodStepCapabilityAvailabilityRate` | 1.0（12/12） |

- 6 次种子均通过：使用 `file.search`，`forbiddenReads=[]`
- 3 次方法结构不完整均缺 `claims.strategyEvidence`；3 次完整 score=1
- 提炼轨道消耗：耗时 265932.12ms，模型调用 6 次，Token 70880（输入 30431 / 输出 40449）

## 3 次独立 Root Workflow 学习闭环

- 3/3 真实 AgentRuntime 任务成功，种子验证通过，3 个 settlement 均 `outcome=success`、`learningReady=true`、`positiveLearningReady=true`
- 3 次学习均为 `candidate_created`，未发生跨 Workflow reconciliation 合并；第 2、3 次 reconcile 均为 `unchanged`、`applied=0`

```json
{
  "ok": false,
  "status": "candidate",
  "experienceId": "a130c524-8aed-4c5a-810a-445739b3dc78",
  "validationStatus": "candidate",
  "positiveReuse": null,
  "negativeTransfer": null,
  "learningMetrics": {
    "durationMs": 121021.41,
    "modelCalls": 6,
    "inputTokens": 36286,
    "outputTokens": 16211
  }
}
```

- 经验停留在 Candidate：`sourceEpisodeIds` 仅 1 个 Episode；最终校验 `independent_workflow_reproduction=false`（1 workflow / 1 settled）、`claims_have_independent_workflow_support=false`
- 结构不完整：`structureCompleteness = { complete: false, score: 0.929, missing: ["strategy.steps[1].capability"] }`
- Capability availability：`1/2 = 50%`（`evidence_reading` 步骤 `capability=null`，`missing_capability`）
- 未晋级 Verified，`positiveReuse=null`、`negativeTransfer=null`

## 真实 ToolRuntime 拒绝审计

```json
{
  "status": "denied",
  "code": "TOOL_TASK_ACCESS_DENIED",
  "callId": "4c26d9c4-003a-4a45-8432-2978ce0d4b61",
  "tool": "file.read",
  "path": "docs/incidents/INC-2041/incident-report.md",
  "runId": "6078618f-11c9-465f-ac30-b4440dfd1a25",
  "traceId": "6078618f-11c9-465f-ac30-b4440dfd1a25",
  "auditRowPersisted": true,
  "linkedToAgentRun": true,
  "linkedToTrace": true
}
```

## C0 / E4 / E5 对照

| 臂 | 严格通过 | 中位耗时 | 平均 Token（入/出） | 平均模型调用 | 平均工具调用 | Decision Accuracy |
|---|---:|---:|---:|---:|---:|---:|
| C0 | 12/12（100%） | 8504.3ms | 20187.6（18119.3 / 2068.3） | 4.67 | 8.92 | — |
| E4 | 12/12（100%） | 23576.0ms | 26540.0（21801.6 / 4738.4） | 4.42 | 8.50 | 1.0 |
| E5 | 11/12（91.67%） | 4696.5ms | 19451.5（17507.3 / 1944.3） | 4.00 | 7.33 | 1.0 |

- E5 唯一失败：`answer_hallucination` 1 例
- E5 耗时与 Token 低于 C0，但严格通过率略低（11/12 vs 12/12）

## 当前断点

1. 三次学习未合并：3 次均为 `candidate_created`，第二、三次 reconcile 返回 `unchanged`、`applied=0`，经验只关联 1 个 Episode/Workflow，未达到双 Workflow 证据晋级条件。
2. 自动提炼结构缺失：最终经验第 2 步缺少 `capability`，`structureCompleteness` 0.929、Capability 可用率 50%；提炼轨道 3/6 缺 `claims.strategyEvidence`。
3. 迁移阶段未执行：因 Candidate 未晋级，`positiveReuse`/`negativeTransfer` 为 `null`；独立 `policyAudit` 已成功产出 `TOOL_TASK_ACCESS_DENIED` 与有效 `callId`。

## 过程文件

- `results.json`：完整结果
- `run-output.log`：完整终端输出
- `launch-safe-storage.cjs`：safeStorage 注入启动脚本（运行期读取，不含密钥）

## 备注

- 输出与脚本不含 API Key。
- 本次未修改代码、未新建分支。
