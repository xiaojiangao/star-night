# 自动学习闭环 DeepSeek 实验（2026-12-18，HEAD 27860c9）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 代码基线：`27860c94a27f2c8bd316a63030c2b1fc6440fc28`（`27860c9`）
- fixture：`deepseek-experience-transfer-v8`
- runId：`transfer-1797610685805`
- 模型：请求与实际服务模型均为 `deepseek-flash`
- 配置：`STARTNIGHT_LEARNING_LOOP_REPEATS=3`、`STARTNIGHT_LEARNING_EXTRACTION_REPEATS=6`、`STARTNIGHT_TRANSFER_REPEATS=2`、`STARTNIGHT_TRANSFER_CATEGORIES=adapt_transfer,negative_transfer_trap`
- 凭据：本机 Electron safeStorage 解密后仅注入子进程环境变量，未输出、未写入仓库

## automaticLearningLoop 总结果

```json
{
  "ok": false,
  "status": "verified",
  "experienceId": "e3e987aa-1e88-4f1d-a5f2-98a0f940713c",
  "validationStatus": "candidate",
  "structureCompleteness": { "complete": true, "score": 1, "missing": [] },
  "capabilityAvailability": { "totalSteps": 2, "availableSteps": 2, "rate": 1 },
  "positiveReuse": { "passed": false },
  "negativeTransfer": { "passed": true },
  "learningMetrics": {
    "durationMs": 137852.331,
    "modelCalls": 3,
    "inputTokens": 17639,
    "outputTokens": 15822
  }
}
```

说明：`status=verified` 表示经验已晋级；顶层 `validationStatus` / `validation` 为脚本 `.find()` 取到的第 1 次校验快照，最终校验位于 `learningResults[2].validations[0]`。`ok=false` 是因为 `positiveReuse.passed=false`。

## 6 项硬指标

| # | 硬指标 | 结果 |
|---|---|---|
| 1 | 3 次真实 AgentRuntime 与 Root Workflow settlement 全部成功 | 通过：3/3 `agentStatus=done`、种子验证通过、结算均 success + 双重 learning readiness |
| 2 | Experience 晋级 Verified，每条 Claim ≥2 个独立 Workflow 有效证据 | 通过：第 1 次 candidate_created，第 2 次 reconcile v2→verified，第 3 次 reconcile v4→verified（3 workflows; 3 settled），最终 8 项校验全部 ok |
| 3 | 结构完整，Capability 动态绑定可用率 100% | 部分通过且存在矛盾：结构 complete score 1；静态 capabilityAvailability 2/2 (100%)；但生产 WorkPlanEngine 报 `WORK_PLAN_CAPABILITY_UNAVAILABLE` |
| 4 | 正向复用执行成功且使用新经验 | 未通过：`positiveReuse.passed=false`，full_exploration，`experienceIdsUsed=[]`，`executionStatus=null`，`verification=unverified`；full exploration 下答案正确（assessment passed）但未走新经验 WorkPlan |
| 5 | 负向迁移明确拒绝旧经验并干净回退 | 通过（原因说明）：`negativeTransfer.passed=true`，full_exploration，`experienceIdsPresented=[]`、`experienceIdsUsed=[]`、`executionStatus=null`；拒绝原因为 `WORK_PLAN_CAPABILITY_UNAVAILABLE` |
| 6 | 保存耗时、模型调用、Token、工具调用 | 已保存，见下文 |

## 三次真实 AgentRuntime 运行

| 运行 | Episode | Workflow | Settlement | 模型/工具调用 | Token（入/出） |
|---|---|---|---|---|---|
| 1 | `a90e3ae1-ba97-4a79-b9cc-97c3eff704b9` | `741ef076-f04c-4781-bb81-e3301ce5f9de` | `3d0bb24a-1b55-4961-9bc7-a3005a094111` | 3 / 7 | 8786 / 2234 |
| 2 | `9dfb64c2-aa25-4845-be7b-780e9e684a8d` | `b35bbcb5-be7d-4954-a3e1-e8d832882a7e` | `3fd59b6d-fa6d-4294-938d-a244ae198218` | 3 / 7 | 8825 / 3868 |
| 3 | `369a3482-48c1-49e0-8fd2-b3b727b23d3` | `4ed2b8b8-93f7-4797-b79a-c8c2e3a41096` | `03f4f216-c69e-45f4-8d99-a1393de9833b` | 4 / 13 | 13378 / 4121 |

## 效率数据

- 学习阶段：耗时 137852.331ms，模型调用 3 次，Token 33461（输入 17639 / 输出 15822）
- 3 次真实种子运行合计：模型调用 10 次，工具调用 27 次，输入 Token 30989，输出 Token 10223
- 正向复用：模型调用 7 次，工具调用 10 次，输入 Token 36885，输出 Token 3966
- 负向迁移：模型调用 7 次，工具调用 14 次
- 同轮提取轨道：`candidateCreationRate=1.0`、`methodStrategyExtractionRate=1.0`、`methodStructureCompletenessRate=1.0`、`claimEvidenceBindingRate=0.9167`、`methodStepCapabilityAvailabilityRate=1.0`
- 同轮迁移对照：C0 12/12、E4 11/12（`answer_hallucination: 1`）、E5 12/12

## 当前断点

经验已通过跨 Workflow 合并晋级 Verified，结构完整且基准静态 Capability 检查为 100%。但正向复用时生产 `ExperienceWorkPlanEngine` 报 `WORK_PLAN_CAPABILITY_UNAVAILABLE`，导致回退 full exploration、`experienceIdsUsed=[]`。问题集中在自动提炼步骤的 Capability 字段与生产 WorkPlanEngine / CapabilityRuntime 的动态绑定契约不一致（基准检查读取 `step.capability`，生产绑定需要可解析的 `tool/toolName` 或 `capabilityId`）。

## 过程文件

- `results.json`：完整结果
- `run-output.log`：完整终端输出
- `launch-safe-storage.cjs`：safeStorage 注入启动脚本（运行期读取，不含密钥）

## 备注

- 输出与脚本不含 API Key。
- 本次未修改代码、未新建分支。
