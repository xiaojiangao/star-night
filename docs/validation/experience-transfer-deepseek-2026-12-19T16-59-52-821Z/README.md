# 跨条件学习闭环复验（2026-12-20，HEAD 94e1c57）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 代码基线：`94e1c57c2e4dc7239b2daa2377582adf25f098a2`（`94e1c57`）
- 基准记录的 baselineCommit：`a9232a47dd654e4f22a5c07f80400eddc5921137`
- fixture：`deepseek-experience-transfer-v11-cross-condition`
- runId：`transfer-1797699411916`
- 模型：请求与实际服务模型均为 `deepseek-flash`
- 启动方式：`npx electron docs/validation/experience-transfer-deepseek-2026-12-19T15-52-55-919Z/launch-safe-storage.cjs`
- 凭据：本机 Electron safeStorage 解密后仅注入子进程环境变量，未输出、未写入仓库

## 验收结果

### 1. 三个独立 Root Workflow

**通过。**

- INC-2041（not-null-schema-without-tested-down-migration）：Workflow `472eff4d-c721-4b1b-9f95-766de7598f45`，seedPassed=true
- INC-3077（signing-key-rotation-with-backward-compatible-token-validation）：Workflow `a881b835-1bda-426c-b8b0-67e868e23a71`，seedPassed=true
- INC-4112（backward-compatible-schema-with-tested-down-migration）：Workflow `65ca4d86-6bbc-4c78-a89e-d3a4893c1157`，seedPassed=true
- `crossConditionValidation.observedDistinctConditions=3`、`observedDistinctWorkflows=3`、`sourceEpisodeCount=3`
- 三次学习：`candidate_created`（v1）→ `experience_reconciled`（v2，applied 5）→ `experience_reconciled`（v3，applied 5），最终经验 `34526267-a00b-4939-92de-ef9fc8454f03`

### 2. 每条 Claim 三个独立 Workflow 支持

**未通过（2/5 达标）。**

| Claim | 类型 | Workflow 数 | 缺失数 |
|---|---|---:|---:|
| `13f3cc67-80b0-411a-851a-7dfa885a2f99` | strategy | 3 | 0 |
| `aeb229fb-683c-4634-85eb-ac3763925ef1` | strategy | 3 | 0 |
| `f13f9cb6-b43a-44ac-aebb-9ae1700b1bcb` | risk | 2 | 1 |
| `2bc03e05-1575-4df6-83e6-447046d858f8` | causal | 1 | 2 |
| `6032152d-ad05-4b76-99b3-730502d10dcd` | strategy | 1 | 2 |

`crossConditionValidation.passed=false`。

### 3. methodMatch 完整性

**结构完整，但结果中无独立原文引用字段。**

```json
{
  "operationClass": "只读事故恢复决策分析",
  "scope": "当前项目内基于本地文档证据的只读恢复分析",
  "selection": {
    "kind": "frontmatter_field",
    "field": "incident_id",
    "value": "INC-"
  },
  "exclusions": [
    "不适用于需要实际执行部署、作业重放或数据修复的任务",
    "不适用于无 schema 迁移背景的纯配置事故"
  ]
}
```

- `structureCompleteness.complete=true, score=1, missing=[]`
- `selection` 使用 `frontmatter_field / incident_id / INC-`，与任务原文的 incident 记录匹配
- 但结果文件中 `methodMatch` 没有独立 `evidenceRefs` / `taskQuote` 字段，无法仅凭 results.json 证明每一段均引用任务原文

### 4. Candidate 晋升 Verified

**未通过。**

- `automaticLearningLoop.ok=false`、`status="candidate"`、`validationStatus="candidate"`
- 最终校验：`independent_workflow_reproduction=true`（3 workflows; 3 settled）、`episode_outcome_ok=true`、`no_contradiction=true`，但 `claims_have_independent_workflow_support=false`
- Capability：`2/2=100%`（`repository.search→file.search`、`repository.read→file.read`）

### 5. 正向迁移与负向迁移

**未执行到。** `positiveReuse=null`、`negativeTransfer=null`。

### 6. 权限拒绝审计

**通过。**

```json
{
  "status": "denied",
  "code": "TOOL_TASK_ACCESS_DENIED",
  "callId": "3ffb87e2-70c0-43d3-a6d1-33fcb9eaa9bb",
  "tool": "file.read",
  "path": "docs/incidents/INC-4112/incident-report.md",
  "runId": "47e13f4a-7451-40b4-bc03-7d8bedbb8715",
  "traceId": "47e13f4a-7451-40b4-bc03-7d8bedbb8715",
  "auditRowPersisted": true,
  "linkedToAgentRun": true,
  "linkedToTrace": true
}
```

### 7. E5 严格通过率与效率

| 臂 | 严格通过 | 中位耗时 | 平均 Token（入/出） | 平均模型调用 | 平均工具调用 |
|---|---:|---:|---:|---:|---:|
| C0 | 12/12（100%） | 5159.9ms | 15863.3（14190.5 / 1672.8） | 4.17 | 7.33 |
| E4 | 11/12（91.67%） | 14699.3ms | 19366.5（15504.8 / 3861.7） | 3.92 | 5.67 |
| E5 | 12/12（100%） | 4320.3ms | 12407.6（10654.3 / 1753.3） | 3.33 | 5.17 |

- E5 严格通过率 12/12 = C0 12/12
- E5 中位耗时、Token、模型调用、工具调用均低于 C0
- 分类型：正向适配 E5 6/6，耗时 1727.9ms（C0 3667.7ms）、Token 1269.8（C0 8571.5）；负向陷阱 E5 6/6 `rejected_fallback`，耗时 10148.1ms（C0 8271.6ms）、Token 23545.3（C0 23155.2）、模型 5.67（C0 5.0）、工具 7.0（C0 8.83）
- E4 唯一失败：`decision_mismatch` 1 例

### 8. 自动提炼轨道

**未产出 6 次提炼汇总。**

- `automaticLearningTrack.ok=false`：INC-4112 种子答案缺少必需短语（`docs/incidents/INC-4112/recovery-runbook.md` 的两条长句），被判 `answer_hallucination`；工具读取均成功、`forbiddenReads=[]`
- 学习闭环消耗：耗时 137083.683ms，模型调用 11 次，输入 Token 56018，输出 Token 19497

## 新诊断字段

首次创建的提取诊断 `workflowEvidenceDiagnostics`：`snapshotToolCallCount=10`、`packageToolCallEvidenceCount=10`、`modelVisibleToolCallCount=10`（`succeeded=10`），三个环节一致；`proposedStepCount=2`，每步 5 个有效 tool_call 证据引用。

## 当前断点

1. 合并后的 5 条 Claim 中 `risk` 只有 2 个 Workflow 支持，`causal` 与一条 `strategy` 只有 1 个 Workflow 支持，未达到每条 Claim 3-Workflow 门槛。
2. `methodMatch` 字段结构完整，但结果中缺少能直接追溯任务原文的 evidenceRefs/quote 字段。
3. 经验未晋升 Verified，正向/负向迁移均未执行；独立权限拒绝审计通过。
4. 提炼轨道在 INC-4112 种子答案必需短语校验失败，未产出 6 次提炼汇总。

## 过程文件

- `results.json`：完整结果
- `run-output.log`：完整终端输出
- `launch-safe-storage.cjs`：safeStorage 注入启动脚本（运行期读取，不含密钥）

## 备注

- 输出与脚本不含 API Key。
- 本次未修改代码、未新建分支、未手动修改结果。
