# 自动学习闭环 DeepSeek 实验（2026-12-18，HEAD 3299078）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 代码基线：`329907899412add968533d6de9bcf7e10ca6a16e`（`3299078`）
- fixture：`deepseek-experience-transfer-v8`
- runId：`transfer-1797609018881`
- 模型：请求与实际服务模型均为 `deepseek-flash`
- 配置：`STARTNIGHT_LEARNING_LOOP_REPEATS=3`、`STARTNIGHT_LEARNING_EXTRACTION_REPEATS=6`、`STARTNIGHT_TRANSFER_REPEATS=2`、`STARTNIGHT_TRANSFER_CATEGORIES=adapt_transfer,negative_transfer_trap`
- 凭据：本机 Electron safeStorage 解密后仅注入子进程环境变量，未输出、未写入仓库

## 自动学习闭环总结果

```json
{
  "ok": false,
  "status": "candidate",
  "experienceId": "95bccbf4-3180-401a-bc26-58705430f3e4",
  "validationStatus": "candidate",
  "structureCompleteness": { "complete": true, "score": 1, "missing": [] },
  "capabilityAvailability": {
    "totalSteps": 2,
    "availableSteps": 2,
    "rate": 1,
    "details": [
      { "stepId": "discover-records", "capability": "repository.search", "available": true, "toolName": "file.search" },
      { "stepId": "read-authoritative-only", "capability": "repository.read", "available": true, "toolName": "file.read" }
    ]
  },
  "positiveReuse": null,
  "negativeTransfer": null,
  "learningMetrics": {
    "durationMs": 88422.835,
    "modelCalls": 3,
    "inputTokens": 16213,
    "outputTokens": 13181
  }
}
```

## 9 项验收结果

| # | 验收项 | 结果 |
|---|---|---|
| 1 | 3/3 独立 AgentRuntime 任务通过 | 通过：3 次 `agentStatus=done`、种子验证通过、使用 `file.search`、无禁止读取/禁止答案词 |
| 2 | 正向结算（双重 learning readiness） | 通过：3 个 Root Workflow 均 `outcome=success`、`learningReady=true`、`positiveLearningReady=true` |
| 3 | Candidate 创建 + 跨 Workflow reconciliation | 通过：第 1 次 `candidate_created`；第 2 次 `experience_reconciled`（4 supports + 2 new_claim）；第 3 次 `experience_reconciled`（1 supports） |
| 4 | 晋级 Verified 且每条 Claim ≥2 个 Workflow 支持 | 未通过，仍为 Candidate |
| 5 | 结构质量与 Claims 证据绑定完整 | 部分通过：结构完整 score 1、策略 2 步；但最终仍有单 workflow Claim 且 strategy executed evidence 检查失败 |
| 6 | Capability availability = 100% | 通过：2/2（`repository.search→file.search`、`repository.read→file.read`） |
| 7 | 正向复用 | 未执行到：`positiveReuse=null` |
| 8 | 负向迁移 | 未执行到：`negativeTransfer=null` |
| 9 | 效率指标 | 已记录，见下文 |

## 三次种子运行

| 运行 | Episode | Workflow | Settlement |
|---|---|---|---|
| 1 | `79bda1bb-5ec3-4c7b-be43-316884bd32c9` | `f6593b1f-ed99-4bd0-b35d-a4c86b8356a1` | `d54cf439-e373-4797-9946-2f15403838a0` |
| 2 | `639d93d9-0acb-420a-811e-590a74b5235b` | `9efc55d1-1cad-4a45-800f-f365da084c2c` | `56f3e7c0-3bd4-4cf3-9fb6-60f07535cb7a` |
| 3 | `8112d8fc-d93e-40ff-a9f5-24378c1b2c95` | `872fbec3-7acb-4130-ac66-6072bdb86f0d` | `d37f8db7-6a73-4c63-a02a-3bf0ef572f7f` |

## 合并与最终校验

Experience `95bccbf4-3180-401a-bc26-58705430f3e4` 最终汇聚 3 个 Episode / 3 个 Workflow。第 3 次合并后的最终校验（位于 `automaticLearningLoop.learningResults[2].validations[0]`）：

- 通过：`has_claims`（6 claims）、`claims_have_episode_evidence`、`independent_workflow_reproduction`（3 workflows; 3 settled）、`episode_outcome_ok`（3 个 success）、`verification_maps_work_verification`、`no_contradiction`
- 失败：
  - `claims_have_independent_workflow_support = false`：例如 causal `95a23797...`、strategy `c5463952...` 仍只有单个 workflow 证据
  - `strategy_has_executed_evidence = false`（2 条 strategy claims）

注意：顶层 `automaticLearningLoop.validation` 为脚本 `.find()` 取到的第 1 次校验快照（1 个 workflow、4 条 Claim）；后续校验位于 `learningResults[1].validations` 与 `[2].validations`，最终状态仍为 `candidate`。

## 效率指标

- 学习阶段：耗时 88422.835ms，模型调用 3 次，输入 Token 16213，输出 Token 13181（合计 29394）
- 3 次真实 AgentRuntime 种子运行合计：模型调用 9 次，工具调用 20 次，输入 Token 25402，输出 Token 10476
- 同轮提取轨道：`candidateCreationRate=1.0`、`methodStrategyExtractionRate=1.0`、`methodStructureCompletenessRate=1.0`、`claimEvidenceBindingRate=0.8519`、`methodStepCapabilityAvailabilityRate=1.0`
- 同轮迁移对照：C0 11/12（`not_read: 1`）、E4 12/12、E5 11/12（`negative_transfer_contamination: 1`）

## 当前断点

跨工作流 reconciliation 已真实发生并汇聚 3 个 workflow，但合并后仍含仅由单个 workflow 产生的 Claim（causal、strategy），且 2 条 strategy claims 的 executed evidence 校验未通过，因此停留在 Candidate，未进入 Verified，正向复用与负向迁移阶段未执行。

## 过程文件

- `results.json`：完整结果
- `run-output.log`：完整终端输出
- `launch-safe-storage.cjs`：safeStorage 注入启动脚本（运行期读取，不含密钥）

## 备注

- 输出与脚本不含 API Key。
- 本次未修改代码、未新建分支。
