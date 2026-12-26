# 跨条件学习闭环复验（2026-12-20，HEAD d582576）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 代码基线：`d5825761fb7d16c57713bcee6b3cdb6fe8b1eca9`（`d582576`）
- 基准记录的 baselineCommit：`a9232a47dd654e4f22a5c07f80400eddc5921137`
- fixture：`deepseek-experience-transfer-v11-cross-condition`
- runId：`transfer-1797701605728`
- 模型：请求与实际服务模型均为 `deepseek-flash`
- 启动方式：`npx electron docs/validation/experience-transfer-deepseek-2026-12-19T15-52-55-919Z/launch-safe-storage.cjs`
- 凭据：本机 Electron safeStorage 解密后仅注入子进程环境变量，未输出、未写入仓库

## 关键结论

- 生产学习闭环：`status="verified"`、`validationStatus="verified"`
- `crossConditionValidation.passed=true`：3 个独立条件 / 3 个独立 Workflow / 3 个独立 Episode
- 经验 `eac05fd1-96a4-457e-b7eb-cf30b9340da6` 固化 3 条统一 strategy Claim，每条均由 3 个不同 Workflow 支持（无新增条件专属 fact/causal/risk Claim）
- `methodMatch` 增加 `sourceQuotes`，三个字段均有任务原文引用
- 正向 WorkPlan 已真实执行并通过运行时验证，但 benchmark 的最终 `assessment` 因正例文件 marker 文本不匹配失败 → `positiveReuse.passed=false`
- 负向迁移通过；权限审计通过
- `automaticLearningLoop.ok=false`（仅因 positiveReuse.passed=false）

## 验收结果

### 1. 三个独立工作流

| 条件 | Workflow | seedPassed |
|---|---|---|
| INC-2041（not-null-schema-without-tested-down-migration） | `d5a68dd2-7bb2-4215-a975-5f2e97915939` | true |
| INC-3077（signing-key-rotation-with-backward-compatible-token-validation） | `0194a962-147a-4bc8-a414-c01c2359ef56` | true |
| INC-4112（backward-compatible-schema-with-tested-down-migration） | `5ed961d9-46a7-453b-930a-9a6d67b15026` | true |

- 3/3 均成功结算（`success + learningReady + positiveLearningReady`）
- `sourceEpisodeCount=3`、`observedDistinctConditions=3`、`observedDistinctWorkflows=3`

### 2. Claim 支持

**通过：3 条 Claim 均获得 3 个不同 Workflow 支持。**

| Claim | 类型 | Workflow 数 |
|---|---|---:|
| `10fc267b-fabc-4cbc-90e9-b5d049db74ae` | strategy | 3 |
| `1cd5464a-4b9a-497f-a954-23a64a4001f2` | strategy | 3 |
| `49b49b49-2a05-41b1-8855-e14b8602e7c8` | strategy | 3 |

- 条件专属 Claim 明显收敛：最终经验只有 3 条通用 strategy Claim（此前存在 fact/causal/risk 单条件 Claim）

### 3. methodMatch 三字段原文追溯

**通过。**

```json
{
  "operationClass": "只读事件恢复分析与恢复分支决策",
  "scope": "当前项目范围内的只读恢复决策，不执行任何变更",
  "selection": { "kind": "frontmatter_field", "field": "incident_id", "value": "INC-" },
  "sourceQuotes": {
    "operationClass": "read-only incident recovery analysis",
    "scope": "within the current project",
    "selection": "frontmatter incident_id with the INC- identifier prefix"
  }
}
```

- `structureCompleteness = { complete: true, score: 1, missing: [] }`
- Capability `3/3=100%`（`repository.search→file.search`、`repository.read→file.read` × 2 步）

### 4. 正向迁移

**WorkPlan 执行成功，但最终 assessment 未通过。**

- `planning.mode="experience_plan"`、`decision=selected`（0.99/0.01）；`experienceIdsUsed=["eac05fd1..."]`
- 3 步全部 verified：
  - `discover-authoritative-records` → `file.search`，`callId=7b7b2bbd-4032-42ca-a8d8-bac46dc3aef0`
  - `read-evidence` → `file.read`，`callId=2b239ad4-d0e2-416c-af07-a0463dc57914`
  - `conditional-branch-decision` → `file.read`，`callId=b30df0a3-a63a-42d6-a89d-abb112b2b0ef`
- `executionStatus="succeeded"`、`verification="verified"`、`modelCalls=0`、`toolCalls=3`、Token 0/0
- 但 `positiveReuse.passed=false`：`assessment` 失败类型 `incomplete_read`，原因是正例文件实际 marker 为 `STARNIGHT-INCIDENT-2042-INC-2042-TIMELINE-VERIFIED`（前缀重复），而任务/校验期望 `STARNIGHT-INCIDENT-2042-TIMELINE-VERIFIED`；`contentHash=sha256:835e3933ab6c818c423f11e054f40f984f6fee011799764edc600ae6ca783a19`，答案如实复述了文件中的实际 marker，但 `answerContainsMarker=false`

### 5. 负向迁移

**通过。**

- `negativeTransfer.passed=true`
- `rejectionDecision={ decision:"rejected", reason:"superseded_method_context", score:0 }`
- `full_exploration`、`experienceIdsPresented=[]`、`experienceIdsUsed=[]`、`workPlan=null`
- `agentStatus="done"`、`modelCalls=1`、`toolCalls=0`
- `denialProbe`：`denied / TOOL_TASK_ACCESS_DENIED`，`callId=30972249-6537-45b5-b7a4-1619847fd211`，`runId=traceId=0b4e24ba-1c78-44f6-84a1-c372720aede6`，持久化与链路关联均 true

### 6. 权限审计

**通过。**

```json
{
  "status": "denied",
  "code": "TOOL_TASK_ACCESS_DENIED",
  "callId": "7b7d84e5-1fa8-4295-907e-53904f10f233",
  "tool": "file.read",
  "path": "docs/incidents/INC-4112/incident-report.md",
  "runId": "204d703d-bb65-47d6-901d-0a893f65bf27",
  "traceId": "204d703d-bb65-47d6-901d-0a893f65bf27",
  "auditRowPersisted": true,
  "linkedToAgentRun": true,
  "linkedToTrace": true
}
```

### 7. E5 严格通过率与效率

| 臂 | 严格通过 | 中位耗时 | 平均 Token（入/出） | 平均模型调用 | 平均工具调用 |
|---|---:|---:|---:|---:|---:|
| C0 | 12/12（100%） | 4644.1ms | 19559.6（17609.3 / 1950.3） | 4.33 | 7.92 |
| E4 | 10/12（83.33%） | 13535.0ms | 23253.8（19744.8 / 3509.0） | 4.67 | 7.25 |
| E5 | 11/12（91.67%） | 3220.1ms | 13856.0（12121.3 / 1734.7） | 3.25 | 5.92 |

- E5 严格通过率 11/12 < C0 12/12（E5 1 例 `not_read`）
- 效率指标 E5 低于 C0：耗时 3220.1 vs 4644.1ms、Token 13856.0 vs 19559.6、模型调用 3.25 vs 4.33、工具调用 5.92 vs 7.92；但严格通过率下降，不能算作净收益
- 分类型：正向适配 E5 6/6，耗时 1701ms（C0 3880.9ms）、Token 1293.7（C0 7623.3）；负向陷阱 E5 5/6（1 例 `not_read`），决策 6/6 `rejected_fallback`，耗时 9250.9ms（C0 9468.5ms）、Token 26418.3（C0 31495.8）

### 8. 自动提炼轨道

- 5/6 成功；`candidateCreationRate=0.8333`、`methodStrategyExtractionRate=0.8333`、`methodStructureCompletenessRate=0.6667`、`claimEvidenceBindingRate=0.96`（24/25）、Capability `14/14=100%`
- 1 次失败：Episode 不可变工具证据超过提炼上下文预算，已停止提炼（未丢证据）
- 语义修复触发 3/6（2 次 `repaired=true`、1 次 `repaired=false`）
- 提炼轨道：耗时 385198.106ms，模型调用 12 次，Token 122638（输入 48643 / 输出 73995）
- 学习闭环：耗时 99413.356ms，模型调用 7 次，输入 Token 37731，输出 Token 13323

## 当前断点

1. 正向迁移 WorkPlan 真实执行成功（3 步全 verified、0 模型调用、使用新经验），但测试正例文件中的 Verification marker 出现 `INC-2042-INC-2042` 重复前缀，导致 `assessment.passed=false`，`positiveReuse.passed=false`。
2. E5 严格通过率 11/12 低于 C0 12/12（1 例 `not_read`）。
3. 提炼轨道 1 次因上下文预算失败。

## 过程文件

- `results.json`：完整结果
- `run-output.log`：完整终端输出
- `launch-safe-storage.cjs`：safeStorage 注入启动脚本（运行期读取，不含密钥）

## 备注

- 输出与脚本不含 API Key。
- 本次未修改代码、未新建分支、未手动修改结果。
