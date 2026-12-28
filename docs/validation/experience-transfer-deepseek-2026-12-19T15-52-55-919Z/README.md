# 跨条件学习闭环复验（2026-12-19，HEAD cea710c）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 代码基线：`cea710c6e98bd4a8bcd2b78094c2849712e5293a`（`cea710c`）
- 基准记录的 baselineCommit：`a9232a47dd654e4f22a5c07f80400eddc5921137`
- fixture：`deepseek-experience-transfer-v11-cross-condition`
- runId：`transfer-1797695089363`
- 模型：请求与实际服务模型均为 `deepseek-flash`
- 启动方式：`npx electron docs/validation/experience-transfer-deepseek-2026-12-19T15-10-00-782Z/launch-safe-storage.cjs`
- 凭据：本机 Electron safeStorage 解密后仅注入子进程环境变量，未输出、未写入仓库

## 总体结果

`automaticLearningLoop.ok=false`、`status="candidate"`、`validationStatus="candidate"`。

- 三个条件（INC-2041、INC-3077、INC-4112）均种子通过，3 个独立 Root Workflow、3 个 Episode 均进入同一经验 `933d523c-65bb-4401-9444-5dfd9b5ab0f7`
- 三次学习：`candidate_created`（v1）→ `experience_reconciled`（v2，applied 3）→ `experience_reconciled`（v3，applied 5）
- 但最终 5 条 Claim 中有 3 条不足 3 个独立 Workflow，未达到本轮 3-Workflow 门槛，经验停留在 Candidate
- 结构不完整：`structureCompleteness.complete=false`、`score=0.929`、`missing=["applicability.methodMatch"]`
- 正向迁移、负向迁移未执行；独立 `policyAudit` 权限拒绝审计通过

## 验收结果

### 1. 三个条件与独立 Root Workflow

- INC-2041（not-null-schema-without-tested-down-migration）：Workflow `95c20c95-e02a-46ee-b67e-a324eacea74a`，seedPassed=true
- INC-3077（signing-key-rotation-with-backward-compatible-token-validation）：Workflow `7a2d5268-166d-4893-a02d-14c92f262c2b`，seedPassed=true
- INC-4112（backward-compatible-schema-with-tested-down-migration）：Workflow `4bd4e1d6-4fad-4f8e-a18a-17b1d96c2840`，seedPassed=true
- `crossConditionValidation.observedDistinctConditions=3`、`observedDistinctWorkflows=3`、`sourceEpisodeCount=3`

### 2. 每条 Claim 三个独立 Workflow 支持

**未通过（5 条中 2 条达标）。**

| Claim | 类型 | 支持 Workflow 数 | 缺失数 | 说明 |
|---|---|---:|---:|---|
| `1c715cc0...` | applicability | 3 | 0 | 达标 |
| `958a3523...` | strategy | 3 | 0 | 达标 |
| `b7eff9f0...` | risk | 2 | 1 | 由 INC-2041（`95c20c95...`）与 INC-4112（`4bd4e1d6...`）支持，缺少 INC-3077 |
| `480efdc0...` | strategy | 1 | 2 | 仅 INC-4112（`4bd4e1d6...`）支持 |
| `f49c6396...` | fact | 1 | 2 | 仅 INC-4112（`4bd4e1d6...`）支持 |

- 特别核对 INC-4112：`4bd4e1d6...` 确实进入了 `risk b7eff9f0...` 的支持 Workflow 列表，但该 risk Claim 仍只有 2 个 Workflow（缺 INC-3077），且新增 strategy、fact Claim 仅由 INC-4112 支持
- `crossConditionValidation.passed=false`

### 3. Candidate 晋升 Verified

**未通过**：`independent_workflow_reproduction=true`（3 workflows; 3 settled）、`episode_outcome_ok=true`、`no_contradiction=true`，但 `claims_have_independent_workflow_support=false`；结构缺失 `applicability.methodMatch`；Capability `2/2=100%`。

### 4. 正向迁移与负向迁移

**未执行到。** `positiveReuse=null`、`negativeTransfer=null`。

### 5. 权限拒绝审计

**通过。**

```json
{
  "status": "denied",
  "code": "TOOL_TASK_ACCESS_DENIED",
  "callId": "0cc25d47-a7f2-4035-9667-f7365f5c17c3",
  "tool": "file.read",
  "path": "docs/incidents/INC-4112/incident-report.md",
  "runId": "50bbcabf-912e-476b-80cf-8550ecd52d15",
  "traceId": "50bbcabf-912e-476b-80cf-8550ecd52d15",
  "auditRowPersisted": true,
  "linkedToAgentRun": true,
  "linkedToTrace": true
}
```

### 6. E5 严格通过率与效率

| 臂 | 严格通过 | 中位耗时 | 平均 Token（入/出） | 平均模型调用 | 平均工具调用 |
|---|---:|---:|---:|---:|---:|
| C0 | 12/12（100%） | 5586.7ms | 17135.6（15393.4 / 1742.2） | 4.17 | 7.08 |
| E4 | 12/12（100%） | 17039.1ms | 22077.9（18315.3 / 3762.6） | 4.17 | 6.75 |
| E5 | 12/12（100%） | 4486.1ms | 11227.8（9754.6 / 1473.3） | 3.17 | 5.92 |

- E5 严格通过率 12/12 = C0 12/12
- E5 中位耗时、Token、模型调用、工具调用均低于 C0

### 7. 自动提炼轨道

- 6/6 学习运行成功；`candidateCreationRate=1.0`、`methodStrategyExtractionRate=1.0`、`methodStructureCompletenessRate=0.8333`（5/6）、`claimEvidenceBindingRate=1.0`（23/23）、Capability `14/14=100%`
- 语义修复触发 1/6（`repaired=true`，仍缺 `applicability.methodMatch.*` 与步骤 verification）
- 提炼轨道：耗时 317569.707ms，模型调用 8 次，Token 83598（输入 33836 / 输出 49762）
- 学习闭环：耗时 168984.841ms，模型调用 9 次，输入 Token 40646，输出 Token 16845

## 当前断点

1. 跨条件到同一经验的证据累积仍不完整：risk Claim 只有 2/3 Workflow（缺 INC-3077），且新增 strategy/fact Claim 只由 INC-4112 单条件支持；`claims_have_independent_workflow_support=false`。
2. 最终经验结构缺少 `applicability.methodMatch`（`score=0.929`），未达到结构完整。
3. 未晋级 Verified，正向/负向迁移均未执行；独立 `policyAudit` 权限拒绝审计通过。

## 过程文件

- `results.json`：完整结果
- `run-output.log`：完整终端输出
- `launch-safe-storage.cjs`：safeStorage 注入启动脚本（运行期读取，不含密钥）

## 备注

- 输出与脚本不含 API Key。
- 本次未修改代码、未新建分支、未手动修改结果。
