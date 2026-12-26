# 跨条件学习闭环复验（2026-12-19，HEAD f23ee94）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 代码基线：`f23ee94d9a745b3a3a2727e89974d7a55486e5c3`（`f23ee94`）
- 基准记录的 baselineCommit：`a9232a47dd654e4f22a5c07f80400eddc5921137`
- fixture：`deepseek-experience-transfer-v11-cross-condition`
- runId：`transfer-1797686918769`
- 模型：请求与实际服务模型均为 `deepseek-flash`
- 启动方式：`npx electron docs/validation/experience-transfer-deepseek-2026-12-19T12-49-40-891Z/launch-safe-storage.cjs`
- 凭据：本机 Electron safeStorage 解密后仅注入子进程环境变量，未输出、未写入仓库

## 验收结果

### 1. 三个条件都产生独立 Episode 和成功 Root Workflow

**三个条件的种子与 Root Workflow 均成功；但仅 2 个 Episode 进入最终经验。**

| 条件 | Episode | Workflow | 种子 | Settlement |
|---|---|---|---|---|
| not-null-schema-without-tested-down-migration（INC-2041） | `839097ff-...` | `507e5fb0-d4c6-4972-9e08-56702135c4cc` | passed | success + 双重 readiness |
| signing-key-rotation-with-backward-compatible-token-validation（INC-3077） | `da759168-3c22-4833-af9e-2870f4ef9f7c` | `e1d3cbbd-086a-4a94-9197-0d6d61327215` | passed | success + 双重 readiness |
| backward-compatible-schema-with-tested-down-migration（INC-4112） | `402bf479-b9d4-47d3-bd82-93646a5608d9` | `fbe7655d-905f-40e6-8391-220b87dab804` | passed | success + 双重 readiness |

- 3/3 条件种子独立验证通过，`crossConditionValidation.observedDistinctConditions=3`、`observedDistinctWorkflows=3`
- 但第 1 次学习为 `episode_retained`（not_candidate），最终经验 `sourceEpisodeIds` 只有 2 个（INC-3077、INC-4112），未覆盖 INC-2041 条件

### 2. 每条 Claim 三个不同 Workflow 独立支持才晋级 Verified

**未通过。**

- 最终 Experience `afba4847-957d-4a15-acfe-9e3969fb2874` 有 4 条 Claim，支持数均不足 3：
  - `fact 1156731a...`：1 个 Workflow（仅 INC-3077）
  - `strategy 13f41ec1...`：2 个 Workflow
  - `risk a0151ea3...`：2 个 Workflow
  - `risk c38f0b0e...`：1 个 Workflow（仅 INC-4112）
- `crossConditionValidation.passed=false`、`sourceEpisodeCount=2`
- 最终校验：`independent_workflow_reproduction=false`（2 workflows; 2 settled）、`claims_have_independent_workflow_support=false`

### 3. 自动提炼形成完整条件化决策经验

**提炼轨道 6/6 完成，但结构完整率仍不足。**

| 指标 | 数值 |
|---|---:|
| 学习运行成功 | 6/6 |
| `candidateCreationRate` | 1.0（6/6） |
| `methodStrategyExtractionRate` | 0.8333（5/6） |
| `methodStructureCompletenessRate` | 0.6667（4/6） |
| `claimEvidenceBindingRate` | 0.9333（14/15） |
| `methodStepCapabilityAvailabilityRate` | 1.0（9/9） |
| 语义修复触发 | 2/6（`repaired=true` 1 次，`repaired=false` 1 次） |

- 提炼轨道消耗：耗时 335805.158ms，模型调用 10 次，Token 107233（输入 53261 / 输出 53972）
- 结构完整 `score=1`（最终经验）：2 个步骤、Capability `2/2=100%`

### 4. 正向迁移与负向迁移

**未执行到。** 经验停在 Candidate，`positiveReuse=null`、`negativeTransfer=null`。

### 5. 真实工具访问拒绝及审计关联

**通过。**

```json
{
  "status": "denied",
  "code": "TOOL_TASK_ACCESS_DENIED",
  "callId": "b134ae8d-5247-4f08-bd6c-418e7e7691cf",
  "tool": "file.read",
  "path": "docs/incidents/INC-4112/incident-report.md",
  "runId": "57cb1700-2ddd-4bf6-86d7-aba9735620f8",
  "traceId": "57cb1700-2ddd-4bf6-86d7-aba9735620f8",
  "auditRowPersisted": true,
  "linkedToAgentRun": true,
  "linkedToTrace": true
}
```

### 6. E5 严格通过率与效率

| 臂 | 严格通过 | 中位耗时 | 平均 Token（入/出） | 平均模型调用 | 平均工具调用 | Decision Accuracy |
|---|---:|---:|---:|---:|---:|---:|
| C0 | 12/12（100%） | 6272.6ms | 20741.3（18565.7 / 2175.6） | 4.42 | 8.50 | — |
| E4 | 11/12（91.67%） | 14032.6ms | 16157.6（13009.5 / 3148.1） | 3.83 | 5.67 | 0.9167 |
| E5 | 12/12（100%） | 3038.5ms | 12716.1（11215.3 / 1500.8） | 3.33 | 5.67 | 1.0 |

- E5 严格通过率 12/12 = C0 12/12
- E5 中位耗时、Token、模型调用、工具调用均低于 C0
- E4 唯一失败：`adapt-monthly-summary` repeat 1 `decision_mismatch`

## 学习闭环运行与消耗

- 3 次种子运行合计：模型调用 16 次、工具调用 32 次、输入 Token 66535、输出 Token 12907
- 学习闭环：耗时 160219.948ms，模型调用 7 次，输入 Token 37034，输出 Token 26245

## 当前断点

1. 第 1 个条件（INC-2041）学习结果为 `episode_retained`，最终经验只汇聚 2 个 Episode/2 个 Workflow，未能让 3 个条件都贡献证据。
2. 合并后的 4 条 Claim 中最高只有 2 个 Workflow 支持，未满足每条 Claim 3 个独立 Workflow 的要求（且含单条件事实 Claim），经验停留在 Candidate。
3. 因未晋级，正向迁移与负向迁移未执行；独立 `policyAudit` 权限拒绝审计通过。

## 过程文件

- `results.json`：完整结果
- `run-output.log`：完整终端输出
- `launch-safe-storage.cjs`：safeStorage 注入启动脚本（运行期读取，不含密钥）

## 备注

- 输出与脚本不含 API Key。
- 本次未修改代码、未新建分支、未手动修改结果。
