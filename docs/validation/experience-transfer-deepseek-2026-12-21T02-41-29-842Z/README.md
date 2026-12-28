# 生产学习跨条件诊断运行（2026-12-21，HEAD e48b27a）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- HEAD：`e48b27a57142fb51aa98befc42154d2e03637eba`（`e48b27a`）
- 基准 baselineCommit：`a9232a47dd654e4f22a5c07f80400eddc5921137`
- fixture：`deepseek-experience-transfer-v11-cross-condition`
- executionMode：`production_learning_claim_repair_diagnostic`
- 模型：请求模型 `deepseek-flash`（`provider.servedModels=[]`，诊断模式未记录实际服务模型列表）
- 配置：`STARTNIGHT_LEARNING_DIAGNOSTIC_ONLY=true`（运行生产学习闭环；自动提炼与迁移 benchmark 跳过）
- 启动方式：仓库 launcher 通过 StarNight 桌面 userData（`appData/startnight`）调用 safeStorage 解密 DeepSeek 凭据；未输出或写入明文凭据
- 原始结果：`results.json`
- 终端输出：`run-output.log`

## 关键 ID

- 诊断学习经验：`8cbea416-4015-4cad-9bbc-a8d003dc2e18`
- 三个独立 Workflow：
  - `3a982b36-4f43-4b8b-893c-b92eb3c2b173`（episode `cd944493-577b-4d8d-9efa-535436317158`，agentRun `709f4ccc-21f1-4d65-bdca-d5dfad25e31a`，settlement `de2674eb-b716-4f1a-8fa5-a9e5ff2bd174`，job `adc5b223-ae4d-45fd-b16a-f174acf759a8`）
  - `ff8f60d3-02c6-46fc-b247-dbce73120c59`（episode `0bfda388-9057-437b-b8a2-c55eec36dc23`，agentRun `5c143fc3-a1a9-431d-8810-7eb8ef16d016`，settlement `0e172f45-d895-4b33-bbd7-bfaaad15ca8e`，job `583827fb-88bb-4b99-954e-b475f591f17d`）
  - `b9b3c83b-27f3-4b3d-a800-4f2009595070`（episode `304c77cf-c492-4c8f-ba8f-1516fc462391`，agentRun `60d0e8c5-f7e4-449f-8a9d-4ecc27ea1604`，settlement `5333686c-7945-4358-b0f8-267edcec9551`，job `fcbbe101-0648-4b3b-ab6d-990adb72f8f3`）
- 权限审计：`TOOL_TASK_ACCESS_DENIED`，runId/traceId `60d0e8c5-f7e4-449f-8a9d-4ecc27ea1604`，`auditRowPersisted=true`、`linkedToAgentRun=true`、`linkedToTrace=true`
- 夹具经验隔离：source experience `be5e68d7-0d54-4fe3-b54c-22c5b3ffc801`、method experience `da0c79f1-bfe3-4415-b4f7-8b481eb4219b`

## 运行结果

- 三个跨条件 fixture 均运行完成（`agentStatus=done`）并通过独立验证：
  - `incident-recovery-INC-2041-cross-condition-v1`：condition `not-null-schema-without-tested-down-migration`，requiredDecision `FORWARD_FIX`
  - `incident-recovery-INC-3077-cross-condition-v1`：condition `signing-key-rotation-with-backward-compatible-token-validation`，requiredDecision `ROLLBACK`
  - `incident-recovery-INC-4112-cross-condition-v1`：condition `backward-compatible-schema-with-tested-down-migration`，requiredDecision `ROLLBACK`
- 每个 fixture 的 `seedVerification.passed=true`：`requiredToolsUsed=["file.search"]`、`missingRequiredTools=[]`、`forbiddenReads=[]`、`forbiddenAnswerTermsPresent=[]`。
- Settlement：三个均为 `outcome=success`、`learningReady=true`、`positiveLearningReady=true`。
- 跨条件维度：`observedDistinctConditions=3`、`observedDistinctWorkflows=3`、`sourceEpisodeCount=3`（要求均为 3）。
- 学习 job：
  - 首次 `candidate_created`：创建经验 `8cbea416-4015-4cad-9bbc-a8d003dc2e18`，状态 `candidate`，`rejectedClaims=[]`。
  - 其余两次 `experience_reconciled`：合并到同一经验，状态仍为 `candidate`。
- Claim：共 5 条（3 strategy、1 risk、1 verification），每条具备 Episode 内证据；`problemEvidenceBacked=true`、`causalEvidenceBacked=false`、`structuredStrategyStepCount=4`、`evidenceBackedClaimCount=5`。
- 独立 Workflow 支持分布：2 条 strategy Claim 达到 3/3 个独立 Workflow；1 条 strategy 为 2/3；verification 为 1/3；risk 为 1/3。
- 验证检查：`independent_workflow_reproduction=true`（3 independent successful workflows; 3 settled），但 `claims_have_independent_workflow_support=false`，因此 `automaticLearningLoop.ok=false`、`validationStatus=candidate`、`crossConditionValidation.passed=false`（未满足“每条 Claim 均须获得三个独立成功 Workflow 支持”）。
- 经验结构：`manualStructuredExecutionExperience.complete=true`（score 1）、`manualCapabilityAgnosticMethodExperience.complete=true`（score 1）；`legacyV3StyleExperience.complete=false`（score 0.833，缺少 strategy 步骤 binding）。
- Capability 绑定：4/4 可用（`repository.search`→`file.search` × 1；`repository.read`→`file.read` × 3）。
- Applicability / exclusions：均存在且结构化；runtimeMatch 含 matchPhrases、requiredTerms、excludedTerms。

## 成本记录

- Seed 证据：`seedModelCalls=3`、`seedToolCalls=4`、`seedInputTokens=5765`、`seedOutputTokens=694`。
- 三个 Workflow loop run：模型调用 6/8/3 次，工具调用 10/11/10 次，输入 26193/37881/12393 Tokens，输出 3626/6165/4291 Tokens。
- 学习闭环汇总（`automaticLearningLoop.learningMetrics`）：`durationMs=152789.665`、`modelCalls=12`、`inputTokens=63451`、`outputTokens=19896`。

## Benchmark 状态

- 诊断模式跳过自动提炼与迁移 benchmark（`automaticLearningTrack.skipped=true`、`records=[]`、`summaries=[]`），因此本轮没有 C0/E4/E5 迁移通过率数据，也不做性能收益结论。
