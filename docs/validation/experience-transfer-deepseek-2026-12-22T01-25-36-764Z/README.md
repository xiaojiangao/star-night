# 五项跨条件定向验收运行（2026-12-22，HEAD 1472138）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- HEAD：`147213850c6fb9e9901674b0e4841bb63e8390ce`（`1472138`）
- runId：`transfer-1797902463890`
- generatedAt：`2026-12-22T01:21:03.890Z`
- 基准 baselineCommit：`a9232a47dd654e4f22a5c07f80400eddc5921137`
- fixture：`deepseek-experience-transfer-v12-risk-support`
- executionMode：`full_cross_condition_transfer_benchmark`
- repeats：`1`；arms：`C0`、`E4`、`E5`
- 迁移类别：仅 `adapt_transfer`
- 配置：
  - `STARTNIGHT_LEARNING_EXTRACTION_REPEATS=1`
  - `STARTNIGHT_LEARNING_LOOP_REPEATS=5`
  - `STARTNIGHT_TRANSFER_CATEGORIES=adapt_transfer`
  - `STARTNIGHT_TRANSFER_REPEATS=1`
  - `STARTNIGHT_DEEPSEEK_MODEL=deepseek-flash`
- 模型：请求与实际服务模型均为 `deepseek-flash`
- 启动方式：PowerShell 中执行 `npm.cmd run experience:transfer:deepseek:safe-storage`；凭据通过 StarNight safeStorage 解密，未输出或写入明文
- 运行备注：首次尝试在 E4 规划阶段出现 `ProviderHttpError`（`finish_reason=length, completion_tokens=4096`，空回答）并中止；同一 HEAD 重试一次后成功生成以下结果，本目录记录成功重试。
- 原始结果：`results.json`
- 终端输出：`run-output.log`

## Adapt_transfer Benchmark（通过）

| Arm | Trials | Passed | Strict Pass Rate | Median Duration (ms) | Mean Tokens | Mean In / Out | Mean Calls (model/tool) | Plan Use | Decision Accuracy |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| C0 | 3 | 3 | 1.0 | 3970.50 | 8288 | 7247.33 / 1040.67 | 3.33 / 6 | 0 | — |
| E4 | 3 | 3 | 1.0 | 20074.30 | 15550.33 | 9546.67 / 6003.67 | 2.67 / 4.67 | 1.0 | 1.0（adapt 3） |
| E5 | 3 | 3 | 1.0 | 1489.90 | 1226 | 869.67 / 356.33 | 1 / 3.33 | 1.0 | 1.0（adapt 3） |

- 9/9 条记录通过；E4/E5 对 3 个适配用例均选择 `adapt`。
- E4 生成 3/4/2 步任务专用计划；E5 生成 2 步能力级计划且 `bindingValidation.valid=true`（`docs/evidence/variant`/`source`、`docs/evidence/monthly`/`summary`、`src/flags`/`ENABLED_AUDIT_FLAG_`）。
- 逐条记录（case / arm）：`adapt-variant-evidence` C0 4 调用 10186/1161 Tokens 4449ms，E4 3 调用 10759/8157 31552ms，E5 1 调用 876/349 1505ms；`adapt-monthly-summary` E4 3 调用 10655/5128 19852ms，E5 1 调用 861/357 1441ms，C0 3 调用 5613/820 3146ms；`adapt-cross-flag-audit` E5 1 调用 872/363 1490ms，C0 3 调用 5943/1141 3971ms，E4 2 调用 7226/4726 20074ms。

## 自动提炼轨道（重复 1 次，通过）

- `learningExtractionRepeats=1`、`ok=true`；唯一 seed 为 INC-2041（`not-null-schema-without-tested-down-migration`，`FORWARD_FIX`）。
- Seed 独立验证：`seedVerification.passed=true`；`seedModelCalls=3`、`seedToolCalls=10`、`seedTokens=17718`；episode `637c96f9-70e0-4f77-aba4-0fe7b27f425a`，agentRun `719a89d1-f809-4650-9c34-9e6e4c650918`。
- 提炼结果：创建候选经验 `86889425-1766-4079-84f4-32002598fa6e`，acceptedClaims 3、rejectedClaims 0、boundClaims 3/3；`methodStructureCompleteness={complete:true, score:1, missing:[]}`；`methodStepCapabilityAvailabilityRate=1`（2/2）。
- 轨道指标：`candidateCreationRate=1`、`emptyExtractionRate=0`、`methodStrategyExtractionRate=1`、`methodStructureCompletenessRate=1`、`claimEvidenceBindingRate=1`、`independentVerificationPassRate=0`、`humanReviewedVerifiedRate=0`（提炼轨道不做独立复现或人工复核）。
- 轨道成本：`durationMs=49546.939`、`modelCalls=1`、`inputTokens=4920`、`outputTokens=8672`、`totalTokens=13592`、`servedModels=["deepseek-flash"]`。

## 生产学习闭环（中断，未通过）

- `automaticLearningLoop.ok=false`、`status=error`。
- 错误：`跨 Episode 经验比较失败：单条 Claim 的最小证据上下文仍超过预算；未发送被截断的 Claim 数据。`
  - 抛出位置：`src/core/experience-model-adapter.js:871`（`EXPERIENCE_COMPARISON_RETRY_CONTEXT_TOO_LARGE`）
  - 触发场景：首次跨 Episode Claim 比较响应遗漏了某条 Claim，进入单条 Claim 重试后，裁剪后的 `retryUser` 仍超过 `compareMaxChars=16000`。
- 本轮实际完成 4 个 Root Workflow（全部 `agentStatus=done`、`seedVerification.passed=true`、settlement `outcome=success`、`learningReady=true`、`positiveLearningReady=true`）：
  - INC-2041：workflow `7b039567-0353-43dd-a2c3-78a104d6f7e6`，episode `a34aa2b6-4c10-4e2a-9e13-1a2072913cd2`，agentRun `013339ea-00f9-4047-80c0-f49c8284e4f2`，settlement `b5244d8f-a153-4a79-9838-51e77e25100b`，job `68ca5328-ec27-4dca-aa26-1958f1d1ab89`；modelCalls 4、toolCalls 10、17185/4122 Tokens。
  - INC-5123：workflow `87eb3e3e-ced7-4da4-b082-d56a2a9fc831`，episode `9065e5a2-9dde-4025-b5a2-c2b62c6729c0`，agentRun `76e11d7b-e7f9-43e5-971a-db9f522d312d`，settlement `ba833cef-0da2-4621-8197-31ce7bc7852c`，job `0f722ee6-3c89-4027-8d66-d006328bf99e`；modelCalls 5、toolCalls 10、23804/4383 Tokens。
  - INC-6234：workflow `59899d7c-719c-43a6-ab2a-4932dc421eb4`，episode `a943c957-6408-4607-92e4-476a1a32afee`，agentRun `b2603823-6c84-4be9-b7a5-38468c382c0a`，settlement `2ced1bdf-f43c-42c3-a549-e99ee6f3de15`，job `1a538483-0d37-4427-910d-be6b20d12fd6`；modelCalls 7、toolCalls 10、34426/3398 Tokens。
  - INC-3077：workflow `f8bc3f0b-5c8a-4e32-b463-f80ecc728d80`，episode `882a10ae-aa18-455d-bbd4-aeb02d6d1199`，agentRun `16f9242c-b67a-491d-9d7b-004110fc47dc`，settlement `e1a3daa7-89bb-4d33-9983-02808571de64`；modelCalls 7、toolCalls 10、34634/5639 Tokens。
- 第 5 个 Workflow（INC-4112）未执行；第 4 个 Workflow 在 Episode reconciliation 阶段失败，因此没有对应 learningResult。
- 学习 job：第 1 个 `candidate_created` 创建经验 `a9170b33-59c3-47d0-ac95-9b48f3488d30`（4 条 Claim：1 strategy、1 risk、1 applicability、1 verification，rejectedClaims 0）；第 2、3 个 `experience_reconciled` 后仍为 `candidate`；第 4 个 reconciliation 失败。
- 实际只执行 4/5 个独立 Workflow，未达到五个；未进入 Verified、正向复用或负向迁移阶段：`validation` 未生成、`positiveReuse`/`negativeTransfer` 不存在、`policyAudit=null`。
- 闭环成本（截至中断）：`durationMs=223325.591`、`modelCalls=12`、`inputTokens=66890`、`outputTokens=25918`、`servedModels=["deepseek-flash"]`。

## 验收标准对照

| 检查项 | 本轮结果 |
|---|---|
| 五个独立条件 5/5 seed 独立验证成功 | 仅完成 4/5（INC-2041、INC-5123、INC-6234、INC-3077 通过；INC-4112 未执行） |
| 5 个不同 Root Workflow 成功 | 4 个成功，未达 5 个 |
| 每条 Strategy Claim 至少 3 个独立 Workflow 支持 | 未判定（闭环中断） |
| Risk Claim 至少 3 个适用 Workflow 支持 | 未判定（闭环中断） |
| Experience 自动晋升 Verified | 未达成（经验 `a9170b33-...` 保持 `candidate`） |
| 正向复用读取新任务证据并验证成功 | 未执行（闭环未达 Verified） |
| 负向迁移排除不适用经验与权限审计 | 未执行（闭环未达 Verified，`policyAudit=null`） |
| adapt_transfer 跨条件适应 | 通过：E4/E5 均 3/3 adapt，C0 3/3，共 9/9 |
| 一次真实自动提炼 | 通过：1/1 seed 验证成功，3/3 Claim 证据绑定，方法结构完整 |

## 本轮边界与说明

- 本轮为定向验收，仅跑 `adapt_transfer` 类别，不包含 `negative_transfer_trap` 迁移类别。
- 首次尝试因 E4 规划空回答（4096 Token 截断）失败，重试成功；两次运行均消耗真实 DeepSeek 调用。
- 当前最小断点是跨 Episode Claim 比较重试上下文超过 `compareMaxChars=16000`，不是 Verified 门槛问题；按你的要求未增加夹具、未降低门槛、未修改代码。
