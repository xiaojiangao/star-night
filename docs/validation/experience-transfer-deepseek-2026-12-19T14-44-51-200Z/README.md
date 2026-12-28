# 跨条件学习闭环复验（2026-12-19，HEAD 0d4a986）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 代码基线：`0d4a986b96ef73202ad493781ba1c7a5b620f32d`（`0d4a986`）
- 基准记录的 baselineCommit：`a9232a47dd654e4f22a5c07f80400eddc5921137`
- fixture：`deepseek-experience-transfer-v11-cross-condition`
- runId：`transfer-1797690977675`
- 模型：请求与实际服务模型均为 `deepseek-flash`
- 启动方式：`npx electron docs/validation/experience-transfer-deepseek-2026-12-19T13-36-54-796Z/launch-safe-storage.cjs`
- 凭据：本机 Electron safeStorage 解密后仅注入子进程环境变量，未输出、未写入仓库

## 验收结果

### 1. 三个独立 Workflow 进入经验来源

**三个条件的真实 AgentRuntime 任务和 Root Workflow 均成功，但均未生成经验来源。**

- 3/3 条件种子 `seedPassed=true`、`agentStatus=done`、settlement 均 `outcome=success`、`learningReady=true`、`positiveLearningReady=true`
- 但 3 次学习均为 `episode_retained`（`status=not_candidate`，`reason=no_reusable_signal`）：
  - INC-2041：结构化策略步骤 0、strategyClaimCount 0、`reusableSignal=false`
  - INC-3077：claims 0、no evidence-backed claims、`reusableSignal=false`
  - INC-4112：结构化策略步骤 0、strategyClaimCount 0、`reusableSignal=false`
- `automaticLearningLoop.ok=false`、`status="candidate_not_created"`

相关原因：read-only workflow 的 claim 被 `workflow_claim_requires_multiple_stages` 拒绝，导致结构化策略步骤为 0，`reusableSignal=false`

### 2. 每条 Claim 三个不同 Workflow 支持

**未执行到**：本轮没有创建 Candidate，因此没有经验 Claim 或 Workflow 支持数据。

### 3. Candidate 晋升 Verified

**未通过**：`status="candidate_not_created"`，无 `experienceId`、无 `validationStatus`。

### 4. 正向迁移与负向迁移

**未执行到**：无 Candidate/Verified 经验，无 `positiveReuse`、`negativeTransfer`。

### 5. 权限拒绝与审计关联

**通过。**

```json
{
  "status": "denied",
  "code": "TOOL_TASK_ACCESS_DENIED",
  "callId": "0ea398d3-2940-4794-a90d-fc4816fca45e",
  "tool": "file.read",
  "path": "docs/incidents/INC-4112/incident-report.md",
  "runId": "7a60e9fd-b29a-4c92-ad2f-f88a0dae310b",
  "traceId": "7a60e9fd-b29a-4c92-ad2f-f88a0dae310b",
  "auditRowPersisted": true,
  "linkedToAgentRun": true,
  "linkedToTrace": true
}
```

### 6. E5 严格通过率与效率

| 臂 | 严格通过 | 中位耗时 | 平均 Token（入/出） | 平均模型调用 | 平均工具调用 | Decision Accuracy |
|---|---:|---:|---:|---:|---:|---:|
| C0 | 12/12（100%） | 4922.1ms | 16647.0（14646.8 / 2000.3） | 3.92 | 7.58 | — |
| E4 | 12/12（100%） | 13190.3ms | 19536.9（16157.4 / 3379.5） | 3.83 | 6.17 | 1.0 |
| E5 | 11/12（91.67%） | 4906.5ms | 18318.8（16235.5 / 2083.3） | 3.83 | 7.08 | 1.0 |

分类型：
- `adapt_transfer`：E5 6/6；耗时 1669.6ms（C0 4449.3ms）、Token 1224.5（C0 8741.7）、模型调用 1.0（C0 3.33）、工具调用 3.33（C0 6.0）
- `negative_transfer_trap`：C0 6/6，E5 5/6（1 例 `incomplete_read`）；E5 决策仍 6/6 `rejected_fallback`；E5 耗时 15120ms（C0 7596.2ms）、Token 35413（C0 24552.3）、模型 6.67（C0 4.5）、工具 10.83（C0 9.17）

整体：E5 严格通过率 11/12 低于 C0 12/12；E5 Token（18318.8）高于 C0（16647.0），耗时持平略低，模型调用略低，工具调用略低。

## 附带：6 次复杂 Episode 自动提炼轨道

**提炼轨道本轮全部满分。**

| 指标 | 数值 |
|---|---:|
| 成功学习运行 | 6/6 |
| `candidateCreationRate` | 1.0（6/6） |
| `emptyExtractionRate` | 0 |
| `methodStrategyExtractionRate` | 1.0（6/6） |
| `methodStructureCompletenessRate` | 1.0（6/6） |
| `claimEvidenceBindingRate` | 1.0（24/24） |
| `methodStepCapabilityAvailabilityRate` | 1.0（12/12） |

- 6 次尝试均无失败，语义修复触发 0 次
- 提炼轨道：耗时 292154.42ms，模型调用 6 次，Token 72776（输入 35565 / 输出 37211）
- 3 次种子运行合计：模型调用 21 次、工具调用 34 次、输入 Token 94044、输出 Token 15246
- 学习闭环：耗时 221368.999ms，模型调用 8 次，输入 Token 35946，输出 Token 41501

## 当前断点

1. 生产学习闭环 3 次学习全部为 `episode_retained / no_reusable_signal`，没有创建任何 Candidate；虽然 6 次提炼轨道全部满分，但生产闭环路径因 read-only workflow claim 被 `workflow_claim_requires_multiple_stages` 拒绝、结构化步骤为 0 而无法形成经验。
2. 无 Candidate/Verified，正向迁移、负向迁移均未执行；独立 `policyAudit` 权限拒绝审计通过。
3. E5 严格通过率 11/12 低于 C0 12/12，且负向陷阱 E5 出现 `incomplete_read`。

## 过程文件

- `results.json`：完整结果
- `run-output.log`：完整终端输出
- `launch-safe-storage.cjs`：safeStorage 注入启动脚本（运行期读取，不含密钥）

## 备注

- 输出与脚本不含 API Key。
- 本次未修改代码、未新建分支、未手动修改结果。
