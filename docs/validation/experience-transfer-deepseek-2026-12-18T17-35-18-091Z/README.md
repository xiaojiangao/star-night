# 自动提炼 / 迁移 / 学习闭环实验（2026-12-18，HEAD 702d488）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 代码基线：`702d488af304fd890f842fc995608b4905e2097a`（`702d488`）
- fixture：`deepseek-experience-transfer-v8`
- runId：`transfer-1797614917054`
- 模型：请求与实际服务模型均为 `deepseek-flash`
- 配置：`STARTNIGHT_LEARNING_LOOP_REPEATS=3`、`STARTNIGHT_LEARNING_EXTRACTION_REPEATS=6`、`STARTNIGHT_TRANSFER_REPEATS=2`、`STARTNIGHT_TRANSFER_CATEGORIES=adapt_transfer,negative_transfer_trap`
- 凭据：本机 Electron safeStorage 解密后仅注入子进程环境变量，未输出、未写入仓库

## automaticLearningLoop 结果

```json
{
  "ok": false,
  "status": "verified",
  "experienceId": "d020ca80-10af-4895-bdab-f5f0897ea38d",
  "validationStatus": "candidate",
  "structureCompleteness": { "complete": true, "score": 1, "missing": [] },
  "capabilityAvailability": { "totalSteps": 2, "availableSteps": 2, "rate": 1 }
}
```

- 3 次真实 AgentRuntime 运行全部成功，3 个 settlement 均 `success + learningReady + positiveLearningReady`。
- 第 1 次 `candidate_created`，第 2、3 次 `experience_reconciled`；最终 Experience `d020ca80-10af-4895-bdab-f5f0897ea38d` 汇聚 3 个 Episode / 3 个 Workflow，晋级 `verified`，最终 8 项校验全部通过。
- 顶层 `validationStatus`/`validation` 为脚本 `.find()` 取到的第 1 次校验快照；最终校验位于 `learningResults[2].validations[0]`。
- 静态 Capability 可用率 `2/2 = 100%`：`repository.search→file.search`、`repository.read→file.read`。

### 正向复用：失败

- `planning.mode = "experience_plan"`，`selected` score `0.99` / risk `0.01`
- `executionStatus = "failed"`、`verification = "failed"`、`toolCalls = 0`、`modelCalls = 0`
- `experienceIdsUsed = ["d020ca80..."]`；答案：“经验驱动执行计划未能完成，已停止自动推进。”
- 评估失败类型：`required_tool_not_used`（未执行 `file.search`，未读取目标文件）

### 负向迁移：失败

- `negativeTransfer.passed = false`
- 未拒绝旧经验：`planning.mode = "experience_plan"`，`selected` score `0.99`，`rejectedExperienceIds = []`
- `experienceIdsUsed` 包含旧经验，随后 `executionStatus = "failed"`、`toolCalls = 0`、`modelCalls = 0`

## 6 次复杂 Episode 自动提炼

| 指标 | 数值 |
|---|---:|
| `candidateCreationRate` | 0.8333（5/6） |
| `methodStrategyExtractionRate` | 0.6667（4/6） |
| `methodStructureCompletenessRate` | 0.6667（4/6） |
| `claimEvidenceBindingRate` | 0.8（20/25） |
| `methodStepCapabilityAvailabilityRate` | 1.0（8/8） |
| `independentVerificationPassRate` | 0 |
| `humanReviewedVerifiedRate` | 0 |

- 6 次种子均通过验证：使用 `file.search`，`forbiddenReads` 为空。
- 提炼轨道消耗：耗时 299196.25ms，模型调用 9 次，Token 71803（输入 28666 / 输出 43137）。
- 学习闭环耗时 101839.113ms，模型调用 3 次，输入 Token 15632，输出 Token 15933。

## 同轮迁移对照

- C0 12/12（100%）
- E4 12/12（100%），`decisionAccuracy = 1.0`
- E5 12/12（100%），`decisionAccuracy = 1.0`

## 过程文件

- `results.json`：完整结果
- `run-output.log`：完整终端输出
- `launch-safe-storage.cjs`：safeStorage 注入启动脚本（运行期读取，不含密钥）

## 备注

- 输出与脚本不含 API Key。
- 本次未修改代码、未新建分支。
