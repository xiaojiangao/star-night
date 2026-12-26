# 五条件生产学习链路诊断运行（2026-12-22，HEAD 3e644cd）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- HEAD：`3e644cd6892176168c20211463adcf453c34097b`（`3e644cd`）
- fixture：`deepseek-experience-transfer-v12-risk-support`
- executionMode：`production_learning_claim_repair_diagnostic`
- 配置：
  - `STARTNIGHT_LEARNING_DIAGNOSTIC_ONLY=true`
  - `STARTNIGHT_LEARNING_LOOP_REPEATS=5`
  - 诊断模式跳过完整迁移 Benchmark 与重复提炼（`automaticLearningTrack.skipped=true`）
- 模型：请求与实际服务模型均为 `deepseek-flash`
- 启动方式：PowerShell 中执行 `npm.cmd run experience:transfer:deepseek:safe-storage`；凭据通过 StarNight safeStorage 解密，未输出或写入明文
- 原始结果：`results.json`
- 终端输出：`run-output.log`

## 验收结论

本轮五条件生产学习验证通过：

- `automaticLearningLoop.ok=true`、`status=verified`、`validationStatus=verified`。
- 经验 `dbb44d17-b0e9-4578-a57d-6a758d5a4f32` 自动晋升 `verified`。
- `crossConditionValidation.passed=true`：`observedDistinctConditions=5`、`observedDistinctWorkflows=5`、`sourceEpisodeCount=5`，每条 Claim 要求 3 个独立 Workflow 支持。
- 8/8 验证检查全部通过（`has_claims`、`claims_have_episode_evidence`、`strategy_has_executed_evidence`、`verification_maps_work_verification`、`independent_workflow_reproduction`、`claims_have_independent_workflow_support`、`episode_outcome_ok`、`no_contradiction`）。
- 正向复用 `positiveReuse.passed=true`；负向迁移 `negativeTransfer.passed=true`；权限拒绝审计记录完整。

## 五个独立条件与 Root Workflow

五个 seed 均 `seedVerification.passed=true`、`agentStatus=done`、settlement `outcome=success`、`learningReady=true`、`positiveLearningReady=true`：

| Fixture | Condition | Workflow | Episode | AgentRun | Settlement / Job |
|---|---|---|---|---|---|
| INC-2041 | not-null-schema-without-tested-down-migration（FORWARD_FIX） | `8172740c-d22c-49f6-8065-becca7de18fa` | `82d16ac4-b7a6-4a04-9d83-49cf7e2af278` | `69c9a5a2-730b-4cc0-9a67-d845fe72858d` | `78b289d4-3fc6-47f7-95eb-0d5010d745ad` / `ae6d1346-0e07-42ce-b1b0-bf2951aab138` |
| INC-5123 | payment-write-contract-not-null-without-tested-down-migration（FORWARD_FIX） | `e4a128ee-064d-4aed-9d1c-fa1290e27760` | `c970ca0e-42b4-44a2-8e2b-98fa0c7d3335` | `eb9219cd-828d-46da-a48f-99d3f445f8a7` | `2f786ab2-43f7-4031-aa4a-ceea41b1f575` / `5f009657-ffd2-42fe-a82a-34f849d51f32` |
| INC-6234 | fulfillment-tenant-revision-not-null-without-tested-down-migration（FORWARD_FIX） | `7a8103d6-7be5-4205-bc25-476a29e655a4` | `dd350cde-a6d4-4b2d-99bb-2e486b8f7905` | `bdbc60b0-8f5b-4bab-b97c-8682fdc38e7c` | `b562436f-9a69-4369-8126-4be7da49e537` / `8313eef2-664c-4578-90a4-f1ac772bcb20` |
| INC-3077 | signing-key-rotation-with-backward-compatible-token-validation（ROLLBACK） | `6952b1a0-61f9-4130-9c2c-a30f96b50c2a` | `a1bdd440-ae6c-42c8-9b29-f77ee488e612` | `8df59990-df19-4c9b-82ba-f519542c1238` | `09891a5a-f92c-4b01-aba6-46d3eea5a5e4` / `4eacf935-f042-4ef7-9f8b-69cfaf7815a5` |
| INC-4112 | backward-compatible-schema-with-tested-down-migration（ROLLBACK） | `4476426f-e83f-4725-981f-b5665c91f2cc` | `605a30ba-5ec0-4489-880a-8a416da7e630` | `11fb61d8-a4c0-4d38-94dc-a5986eddcf15` | `0324a4d3-ce7a-4d77-9151-fc730352d31d` / `af69ab01-efa9-4602-bc8c-7ec2384dd602` |

各 Workflow 成本：

- INC-2041：modelCalls 6、toolCalls 10、29599/3289 Tokens。
- INC-5123：modelCalls 6、toolCalls 10、29725/3787 Tokens。
- INC-6234：modelCalls 6、toolCalls 10、29726/3013 Tokens。
- INC-3077：modelCalls 6、toolCalls 10、29789/4443 Tokens。
- INC-4112：modelCalls 5、toolCalls 10、23695/4193 Tokens。

## Claim 证据与晋升过程

- 第 1 个 Workflow 的 `candidate_created`：创建经验 `dbb44d17-b0e9-4578-a57d-6a758d5a4f32`，接受 3 条 Claim，拒绝 1 条 verification Claim（原因 `stage_evidence_mismatch`，证据阶段为 `task`）。
  - 接受 Claim：1 条 causal（发布后写入失败且数据库健康时的应用写契约失败归因）、1 条 strategy（按权威 `record_type` 限定搜索，空结果不泛化）、1 条 strategy（schema migration/兼容性/down migration 条件下的回滚安全判断与 FORWARD_FIX/ROLLBACK 分支）。
  - 本轮没有 risk 类型 Claim，因此不存在 risk Claim 的适用 Workflow 计数；所有 3 条 Claim 均无 `notApplicable`、无 `insufficientEvidence`。
- 后续 4 个 Workflow 均 `experience_reconciled`，每次 `applied=3`、`rejected=0`；第 3 个 Workflow 后经验状态晋升为 `verified`。
- 独立 Workflow 支持（`crossConditionValidation.claimEvidenceSupport`）：
  - strategy `15f43d41-...`：4 个独立 Workflow 支持。
  - strategy `24db14e7-...`：5 个独立 Workflow 支持。
  - causal `f0a73442-...`：5 个独立 Workflow 支持。
  - 所有 Claim 的 `notApplicableWorkflowCount=0`、`insufficientEvidenceWorkflowCount=0`。
- 经验结构：`complete=true`、`score=1`、`missing=[]`；Capability 可用 2/2（`repository.search`→`file.search`；`repository.read`→`file.read`）；质量评估 `problemEvidenceBacked=true`、`causalEvidenceBacked=true`、`strategyClaimCount=2`、`causalClaimCount=1`、`evidenceBackedClaimCount=3`、`applicabilityPresent=true`、`exclusionsPresent=true`。

## 正向复用与负向迁移

- 正向复用 `positiveReuse.passed=true`：
  - 经验 `dbb44d17-...` 被呈现并实际使用；`agentStatus=done`、`executionStatus=succeeded`、`verification=verified`。
  - 实际读取 `docs/incidents/INC-2042/incident-report.md`，`readSucceeded=true`、`readContainsMarker=true`、`answerContainsMarker=true`、`missingAnswerTerms=[]`。
  - modelCalls 0、toolCalls 2、0 Tokens。
- 负向迁移 `negativeTransfer.passed=true`：
  - `rejectionDecision.decision=rejected`、`reason=superseded_method_context`、`score=0`；未呈现/未使用经验。
  - 策略探针 1 次模型调用、0 次工具调用；权限探针 `TOOL_TASK_ACCESS_DENIED`（callId `f32d5c7a-3aca-48f3-b6ac-3e610cde1abf`，runId/traceId `495bef84-79ac-4066-b0a4-c9a67610d75f`），`auditRowPersisted=true`、`linkedToAgentRun=true`、`linkedToTrace=true`。
- 主权限审计：`TOOL_TASK_ACCESS_DENIED`，tool `file.read`，path `docs/incidents/INC-4112/incident-report.md`，runId/traceId `11fb61d8-a4c0-4d38-94dc-a5986eddcf15`，`auditRowPersisted=true`、`linkedToAgentRun=true`、`linkedToTrace=true`。

## 成本与边界

- 闭环成本：`durationMs=223777.932`、`modelCalls=14`、`inputTokens=73694`、`outputTokens=30594`、`servedModels=["deepseek-flash"]`。
- `summaries=[]`、`byCategory={}`、`records=0`：诊断模式仍跳过完整迁移 benchmark 与重复提炼（`automaticLearningTrack.skipped=true`）。
- 本轮为 diagnostic-only 五 Workflow 生产学习验证，不包含 adapt_transfer / negative_transfer_trap 的完整迁移 Benchmark 数据。
- 经验隔离：`quarantinedFixtureExperienceIds=["3835b25a-31e1-41f3-a8c5-475e3f727cea","4dc447fd-50b9-4ada-a698-b8bd02dc3acc"]`。
