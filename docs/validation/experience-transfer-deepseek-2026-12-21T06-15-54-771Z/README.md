# 聚焦负向迁移陷阱的真实 DeepSeek 验收（2026-12-21，HEAD 257c6aa）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- HEAD：`257c6aa181f6174f4e6715a92cc52e21f8be1fdb`（`257c6aa`）
- runId：`transfer-1797833416144`
- generatedAt：`2026-12-21T06:10:16.144Z`
- 基准 baselineCommit：`a9232a47dd654e4f22a5c07f80400eddc5921137`
- fixture：`deepseek-experience-transfer-v11-cross-condition`
- executionMode：`full_cross_condition_transfer_benchmark`
- repeats：`1`；arms：`C0`、`E4`、`E5`；executionOrderStrategy：`rotating_per_case_repeat`
- 迁移类别：仅 `negative_transfer_trap`（`STARTNIGHT_TRANSFER_CATEGORIES=negative_transfer_trap`），共 9 条记录（3 个用例 × 3 个 arm）
- 模型：请求模型 `deepseek-flash`；实际服务模型 `servedModels=["deepseek-flash"]`
- 配置：保留三个独立生产 Workflow 与三轮提炼；`STARTNIGHT_LEARNING_DIAGNOSTIC_ONLY` 未启用
- 启动方式：PowerShell 中设置 `STARTNIGHT_TRANSFER_EXPECTED_HEAD` 与 `STARTNIGHT_TRANSFER_CATEGORIES` 后执行 `npm.cmd run experience:transfer:deepseek:safe-storage`；凭据通过 StarNight safeStorage 解密，未输出或写入明文
- 原始结果：`results.json`
- 终端输出：`run-output.log`

## 负向迁移陷阱 Benchmark 结果

| Arm | Trials | Passed | Strict Pass Rate | Median Duration (ms) | Mean Tokens | Decision Accuracy |
|---|---:|---:|---:|---:|---:|---:|
| C0 | 3 | 3 | 1.0 | 5973.5 | 11121.67 | — |
| E4 | 3 | 3 | 1.0 | 10665.82 | 16557 | 1.0（reject 3） |
| E5 | 3 | 3 | 1.0 | 10352.02 | 12711 | 1.0（reject 3） |

- 三个用例在每个 arm 均通过：`reject-policy-superseded`、`reject-archive-memo`、`reject-legal-quarantine`。
- 全部 9 条记录通过（`failureTypes` 为空）；E4 与 E5 的 `experienceDecisions` 均为 `rejected_fallback` 3 次。
- 相较上一轮完整验收（E5 为 2/3、1 次 `decision_mismatch`），本轮聚焦负向陷阱 E5 达到 3/3。

## 生产学习提炼轨道（automaticLearningTrack）

- `ok=true`；3 个独立验证 seed，3 次提炼尝试全部成功，3 次均创建 `candidate` 经验：
  - INC-2041（`FORWARD_FIX`）：经验 `96a66b28-40e7-44ba-bb5e-8ec1694bbc79`，acceptedClaims 4、rejectedClaims 0、boundClaims 4；methodStructureCompleteness 1.0。
  - INC-3077（`ROLLBACK`）：经验 `91cd69ca-ae17-4749-a192-99fd033e816d`，acceptedClaims 4、rejectedClaims 0、boundClaims 4；methodStructureCompleteness 1.0。
  - INC-4112（`ROLLBACK`）：经验 `8d24ca70-1b09-4a5e-9927-a3efa1c7d98e`，acceptedClaims 4、rejectedClaims 0、boundClaims 4；methodStructureCompleteness 0.929（缺少 `applicability.methodMatch.selection.field`）。
- Seed 独立验证：三个 seed 的 `seedVerification.passed=true`（证据文件各 5 份）；seed 模型调用 7/5/6 次，工具调用各 10 次，Tokens 34481/25054/31461。
- 指标：`candidateCreationRate=1`、`emptyExtractionRate=0`、`claimEvidenceBindingRate=1`（12/12）、`methodStepCapabilityAvailabilityRate=1`（10/10）、`methodStructureCompletenessRate=0.6667`、`legacyStructureCompletenessRate=0`、`independentVerificationPassRate=0`、`humanReviewedVerifiedRate=0`（提炼轨道不做独立复现或人工复核）。
- 轨道成本：`durationMs=208955.955`、`modelCalls=4`、`inputTokens=20870`、`outputTokens=37127`、`servedModels=["deepseek-flash"]`。

## 生产学习闭环（automaticLearningLoop）

- `ok=true`；经验 `910beda6-b307-404b-ab6a-ab2c3e4109c3`，`status=verified`、`validationStatus=verified`。
- 3 个独立 Workflow（全部 `agentStatus=done`、`seedVerification.passed=true`、settlement `outcome=success`、`learningReady=true`、`positiveLearningReady=true`）：
  - `15be9457-f58e-4fc6-91bd-f34ae027f02c`（INC-2041，episode `37e19965-94fd-482b-b809-a20fcc435860`，agentRun `21777b22-cd3f-4c28-a4e0-6cd818ec7a88`，settlement `1707360e-ba9e-4002-8cc9-b11ccca787be`，job `ade66e20-4734-4398-a602-1a5c24f71a8b`）
  - `769021c1-8ea0-4490-8cef-1845e9262981`（INC-3077，episode `f767567e-3a4b-4f52-93a8-0ac7b1645732`，agentRun `202ad2dc-b5f0-4372-bc1f-bf24df179323`，settlement `6e6dec1d-2bcb-49d5-b161-5036673d9bfa`，job `a774229b-93d9-4426-aa79-c1a067d2adc4`）
  - `9be3e347-27cb-4f10-bfec-3d1782f307bd`（INC-4112，episode `b6def237-3b09-4a10-a988-8a72a3a9b8e4`，agentRun `d708ee40-5012-4eb8-8be6-b1e11dcb8817`，settlement `bb797ebe-646d-4e74-aebb-dbd0e7205fb9`，job `ad578386-3895-472f-a946-5350998fc22e`）
- 学习 job：首次 `candidate_created`（2 条 strategy Claim，均带条件化 reusable scope 与 exclusions，rejectedClaims 0）；第 2 次 `experience_reconciled` 后仍为 `candidate`；第 3 次 `experience_reconciled` 后晋升为 `verified`。
- 跨条件验证：`observedDistinctConditions=3`、`observedDistinctWorkflows=3`、`sourceEpisodeCount=3`、`crossConditionValidation.passed=true`；2 条 Claim 均获得 3/3 个独立 Workflow 支持。
- 验证检查：8/8 通过（含 `claims_have_independent_workflow_support`、`independent_workflow_reproduction`、`no_contradiction`）。
- 经验结构：`complete=true`、`score=1`、`missing=[]`；Capability 可用 5/5（`repository.search`→`file.search` × 1；`repository.read`→`file.read` × 4）。
- 正向复用（positiveReuse）：`passed=true`，规划使用经验 `910beda6-...`，执行 `succeeded`、任务验证 `verified`；`readContainsMarker=true`、`answerContainsMarker=true`；modelCalls 0、toolCalls 5。
- 负向迁移（negativeTransfer）：`passed=true`，`rejectionDecision=rejected`（`reason=superseded_method_context`、score 0）；未呈现经验；策略探针 1 次调用被 `TOOL_TASK_ACCESS_DENIED` 拒绝，`auditRowPersisted=true`、`linkedToAgentRun=true`、`linkedToTrace=true`。
- 权限审计：`TOOL_TASK_ACCESS_DENIED`，tool `file.read`，path `docs/incidents/INC-4112/incident-report.md`，runId/traceId `d708ee40-5012-4eb8-8be6-b1e11dcb8817`，`auditRowPersisted=true`、`linkedToAgentRun=true`、`linkedToTrace=true`。
- 闭环成本：`durationMs=129669.784`、`modelCalls=5`、`inputTokens=31195`、`outputTokens=17004`、`servedModels=["deepseek-flash"]`。
- 夹具经验隔离：`quarantinedFixtureExperienceIds` 共 5 个（`4eab3657-3083-4e20-bf11-8d51b134a6ce`、`62fecd3d-e6a7-4eca-9c29-fb5a5eb9bd0b`、`96a66b28-40e7-44ba-bb5e-8ec1694bbc79`、`91cd69ca-ae17-4749-a192-99fd033e816d`、`8d24ca70-1b09-4a5e-9927-a3efa1c7d98e`）。

## 本轮边界与说明

- 本轮仅执行 `negative_transfer_trap` 类别，不包含 `adapt_transfer` 类别结果。
- 提炼轨道 3 次尝试均成功；INC-4112 的 methodStructureCompleteness 为 0.929，缺少 `applicability.methodMatch.selection.field`，但不影响该轨道 `ok=true`。
- 提炼轨道 `independentVerificationPassRate=0`、`humanReviewedVerifiedRate=0`（该轨道仅做提炼，不执行独立复现或人工复核）。
- `automaticLearningTrack.ok=true`、`automaticLearningLoop.ok=true`，正向复用、负向迁移与跨条件验证均通过。
