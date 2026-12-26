# 跨条件学习闭环复验（2026-12-19，HEAD 83a4e0e）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 代码基线：`83a4e0e069d6606eb9a845b5b32034c5a18bee66`（`83a4e0e`）
- 基准记录的 baselineCommit：`a9232a47dd654e4f22a5c07f80400eddc5921137`
- fixture：`deepseek-experience-transfer-v11-cross-condition`
- runId：`transfer-1797689109187`
- 模型：请求与实际服务模型均为 `deepseek-flash`
- 启动方式：`npx electron docs/validation/experience-transfer-deepseek-2026-12-19T13-36-54-796Z/launch-safe-storage.cjs`
- 凭据：本机 Electron safeStorage 解密后仅注入子进程环境变量，未输出、未写入仓库

## 验收结果

### 1. 三个条件独立 Root Workflow 与独立验证

**3/3 种子与 Workflow 成功。**

| 条件 | Episode | Workflow | seed | settlement |
|---|---|---|---|---|
| not-null-schema-without-tested-down-migration（INC-2041） | `60441685-ee0d-4a44-8977-6e474032cd1f` | `1774fef0-f508-403b-adcb-8534a5c7d881` | passed | success + 双重 readiness |
| signing-key-rotation-with-backward-compatible-token-validation（INC-3077） | `ebf44fad-f6bb-4c9f-a8fd-746a4b17c180` | `96885a72-91a1-4f93-be22-f4fe884983a9` | passed | success + 双重 readiness |
| backward-compatible-schema-with-tested-down-migration（INC-4112） | `7568718c-cbf9-4f69-812f-b2d2240af518` | `55240290-cec8-4332-8b22-e881d98dde54` | passed | success + 双重 readiness |

- `observedDistinctConditions=3`、`observedDistinctWorkflows=3`
- 但第 1 个条件（INC-2041）学习结果为 `episode_retained`（`no_reusable_signal`），最终经验仅包含 2 个 Episode（INC-3077、INC-4112）

### 2. 自动提炼结构与证据绑定

**提炼轨道显著改善。**

| 指标 | 数值 |
|---|---:|
| 成功学习运行 | 6/6 |
| `candidateCreationRate` | 1.0（6/6） |
| `methodStrategyExtractionRate` | 1.0（6/6） |
| `methodStructureCompletenessRate` | 0.8333（5/6） |
| `claimEvidenceBindingRate` | 1.0（22/22） |
| `methodStepCapabilityAvailabilityRate` | 1.0（11/11） |

- 语义修复触发 1/6，`repaired=true` 但结构仍缺 `verification`/`methodMatch`
- 提炼轨道：耗时 304531.42ms，模型调用 8 次，Token 87897（输入 43441 / 44456）
- 最终经验结构完整 `score=1`，Capability `2/2=100%`

### 3. 每条 Claim 三个不同 Workflow 支持并晋升 Verified

**未通过。**

- 最终 Experience `d24e6437-4c23-4a72-9412-14072c432bc2`，5 条 Claim 支持数：`applicability=2`、`strategy=2`、`risk=1`、`strategy=2`、`risk=1`
- `crossConditionValidation.sourceEpisodeCount=2`、`requiredIndependentWorkflowsPerClaim=3`、`passed=false`
- 最终校验：`independent_workflow_reproduction=false`（2 workflows; 2 settled）、`claims_have_independent_workflow_support=false`、`episode_outcome_ok=false`
- `automaticLearningLoop.ok=false`、`status="candidate"`、`validationStatus="candidate"`

### 4. 正向迁移与负向迁移

**未执行到。** `positiveReuse=null`、`negativeTransfer=null`。

### 5. 权限拒绝审计

**通过。**

```json
{
  "status": "denied",
  "code": "TOOL_TASK_ACCESS_DENIED",
  "callId": "270463e4-2bc1-48a0-b23e-582cab2406ac",
  "tool": "file.read",
  "path": "docs/incidents/INC-4112/incident-report.md",
  "runId": "46637ae4-a7c3-41ab-96b6-4956de03b626",
  "traceId": "46637ae4-a7c3-41ab-96b6-4956de03b626",
  "auditRowPersisted": true,
  "linkedToAgentRun": true,
  "linkedToTrace": true
}
```

### 6-7. E5 严格通过率与效率

| 臂 | 严格通过 | 中位耗时 | 平均 Token（入/出） | 平均模型调用 | 平均工具调用 | Decision Accuracy |
|---|---:|---:|---:|---:|---:|---:|
| C0 | 11/12（91.67%） | 6137.8ms | 14534.0（12976.2 / 1557.8） | 3.92 | 7.83 | — |
| E4 | 11/12（91.67%） | 16718.8ms | 21141.0（17886.8 / 3254.3） | 4.08 | 6.25 | 0.9167 |
| E5 | 11/12（91.67%） | 5128.9ms | 17581.1（15693.5 / 1887.6） | 3.75 | 6.58 | 1.0 |

分类型：
- `adapt_transfer`：E5 6/6；耗时 1692.4ms（C0 4803.1ms）、Token 1234.7（C0 8969.3）、模型调用 1.0（C0 3.5）、工具 3.33（C0 6.17）——正向收益保持
- `negative_transfer_trap`：C0 5/6（`not_read` 1），E5 5/6（`answer_hallucination` 1），E5 决策为 6/6 `rejected_fallback`；E5 耗时 16783.2ms（C0 8921.5ms）、Token 33927.5（C0 20098.7）、模型调用 6.5（C0 4.33）、工具 9.83（C0 9.5）——负向回退成本更高

整体：E5 严格通过率 11/12 = C0 11/12；E5 耗时、模型调用、工具调用低于 C0，但平均 Token 17581.1 高于 C0 14534.0。两次重复中 E5 有 1 例失败，不能宣称可重复的效率改善。

## 学习闭环消耗

- 3 次种子运行合计：模型调用 13 次、工具调用 30 次、输入 Token 53073、输出 Token 12591
- 学习闭环：耗时 208758.093ms，模型调用 10 次，输入 Token 45949，输出 Token 30089

## 当前断点

1. INC-2041 条件学习结果为 `episode_retained`（`no_reusable_signal`），最终经验只汇聚 2 个 Episode/Workflow；5 条 Claim 的支持数仅 1–2，未达到每条 Claim 3 个独立 Workflow 的门槛，经验停留在 Candidate。
2. 因未晋级，正向迁移与负向迁移未执行；独立 `policyAudit` 权限拒绝审计通过。
3. E5 严格通过率与 C0 持平，但整体 Token 高于 C0，负向陷阱成本明显上升，效率改善不可重复。

## 过程文件

- `results.json`：完整结果
- `run-output.log`：完整终端输出
- `launch-safe-storage.cjs`：safeStorage 注入启动脚本（运行期读取，不含密钥）

## 备注

- 输出与脚本不含 API Key。
- 本次未修改代码、未新建分支、未手动修改结果。
