# 生产学习 Claim 修复诊断运行（2026-12-20，HEAD 111c4ec）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- HEAD：`111c4ec5652f98b4bc40609ca9f6fcd4d4199dd1`（`111c4ec`）
- 基准 baselineCommit：`a9232a47dd654e4f22a5c07f80400eddc5921137`
- fixture：`deepseek-experience-transfer-v11-cross-condition`
- executionMode：`production_learning_claim_repair_diagnostic`
- 模型：请求与实际服务模型均为 `deepseek-flash`
- 配置：`STARTNIGHT_LEARNING_DIAGNOSTIC_ONLY=true`（1 个生产学习 Workflow；自动提炼和迁移 benchmark 跳过）
- 原始结果：`results.json`
- 终端输出：`run-output.log`
- 本轮顶层未生成 benchmark `runId`（诊断模式不走完整 benchmark 入口）；关联 ID：
  - agentRunId / policyAudit.runId：`2ea64dac-936d-4752-87c0-728a0cf6aede`
  - workflowId：`ca4ae126-ccec-4676-bd95-12a624ae69f2`
  - settlementId：`f73bef68-f33d-4c75-b31c-2b85f6047e58`
  - experienceId：`3f853290-9149-4b1b-adf2-fca026eca4b4`

## 启动说明

- 仓库 launcher 在本机解析到 `AppData/Roaming/startnight/providers.json`，该文件不存在；未修改仓库文件，使用 `.startnight/` 临时副本将 providers 配置路径指向本机现有 `~/.startnight/providers.json`，同时保持 StarNight 桌面 userData（`appData/startnight`）进行 safeStorage 解密。
- 临时副本仅用于本机运行，仓库未变更；凭据没有输出或写入仓库。

## 运行结果

- 生产 seed（`incident-recovery-INC-2041-cross-condition-v1`）通过独立验证：5 份证据已读，`requiredToolsUsed=["file.search"]`，`missingRequiredTools=[]`，`forbiddenReads=[]`，`forbiddenAnswerTermsPresent=[]`。
- Settlement：`success`、`learningReady=true`、`positiveLearningReady=true`。
- 学习 job：`operation=candidate_created`；创建经验 `3f853290-9149-4b1b-adf2-fca026eca4b4`，状态 `candidate`。
- 经验结构：`structureCompleteness={complete:true, score:1, missing:[]}`。
- Capability 绑定：3/3（`repository.search`→`file.search`；`repository.read`→`file.read` × 2）。
- 提取步骤：3 个步骤（`s1-scoped-discovery`、`s2-read-authoritative-records`、`s3-branch-and-verification`）；每步 5/5 有效 `tool_call` evidenceRefs，含 objective、verification、failureHandling。
- `applicability.methodMatch`：`identifier_prefix` + `incident_id` + `INC-`，`sourceQuotes` 齐全；`runtimeMatch` 包含 matchPhrases/requiredTerms/excludedTerms。
- Claim：4 条接受（3 strategy、1 risk），每条均有 5 条 Episode 证据引用；1 条 verification Claim 因 `episode_local_observation_not_reusable` 被拒。
- 引用质量：`problemEvidenceBacked=true`、`structuredStrategyStepCount=3`、`strategyClaimCount=3`、`evidenceBackedClaimCount=4`；`causalEvidenceBacked=false`。
- 权限审计：`TOOL_TASK_ACCESS_DENIED`，`auditRowPersisted=true`，`linkedToAgentRun=true`，`linkedToTrace=true`。
- 生命周期：`candidate`，`validationStatus=candidate`（单 Workflow 诊断模式按设计不满足独立复现门槛，未晋升 Verified）。
- 单 Workflow 支持情况：4 条 Claim 的 `workflowCount` 均为 1（要求 3）；`crossConditionValidation.passed=false`（observed conditions/workflows = 1/3），`positiveReuse=null`、`negativeTransfer=null`；`automaticLearningLoop.ok=false`。
- Seed 运行成本：5 次模型调用、10 次工具调用、23065 输入 / 4468 输出 Tokens；学习 job 成本：1 次模型调用、7274 输入 / 7829 输出 Tokens、约 44.7s。

## Benchmark 状态

- 本轮诊断模式跳过自动提炼与迁移 benchmark（`automaticLearningTrack.skipped=true`；`records=[]`），因此无 C0/E4/E5 严格通过率数据，也不做性能收益结论。
