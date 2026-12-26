# 两 Workflow 生产学习链路诊断运行（2026-12-22，HEAD c1f1340）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- HEAD：`c1f1340f41373041197a2d89fd1c53ac19050400`（`c1f1340`）
- fixture：`deepseek-experience-transfer-v12-risk-support`
- executionMode：`production_learning_claim_repair_diagnostic`
- 配置：
  - `STARTNIGHT_LEARNING_DIAGNOSTIC_ONLY=true`
  - `STARTNIGHT_LEARNING_LOOP_REPEATS=2`
  - 诊断模式自动跳过完整迁移 Benchmark 与重复提炼提取（`automaticLearningTrack.skipped=true`）
- 模型：请求与实际服务模型均为 `deepseek-flash`
- 启动方式：PowerShell 中执行 `npm.cmd run experience:transfer:deepseek:safe-storage`；凭据通过 StarNight safeStorage 解密，未输出或写入明文
- 原始结果：`results.json`
- 终端输出：`run-output.log`

## 生产学习闭环结果

- 闭环：`automaticLearningLoop.ok=false`、`status=candidate`、`validationStatus=candidate`（诊断模式仅运行 2 个 Workflow，未达 Verified 的 3 Workflow 门槛，属预期）。
- 经验：`5e3f45cc-f395-4ded-8cc9-e437a295d400`，保持 `candidate`。
- 两个生产 Workflow 全部成功（`agentStatus=done`、`seedVerification.passed=true`、settlement `outcome=success`、`learningReady=true`、`positiveLearningReady=true`）：
  - INC-2041：workflow `f7664100-f7b1-4751-8669-38a3a030db61`，episode `cc0ccf82-beee-4fbb-93bb-1d7958792839`，agentRun `9ba6a581-03f8-4226-99e5-974b7d44ccf1`，settlement `44f03e66-3514-4211-8b2c-e18deb5acf71`，job `9746b73d-1a42-4d71-8dcb-b19afd8e611d`；modelCalls 3、toolCalls 10、14011/3216 Tokens。
  - INC-5123：workflow `8389e420-c16a-4673-a557-059371fcc698`，episode `7e247beb-c7c6-44b6-ac8e-21619b40fea0`，agentRun `adaf07b2-16a7-45ed-a533-37af495b8f5f`，settlement `af766bad-1ad6-4485-a106-a3d466fc547e`，job `88d80e0e-79b6-43bf-92c3-2b8b4ffbe3bb`；modelCalls 4、toolCalls 10、17330/4656 Tokens。
- 第 1 个 Workflow 的学习 job：`candidate_created`，创建 5 条 Claim（4 strategy、1 risk），rejectedClaims 0，各条证据数 5/4/3/2/2。
- 第 2 个 Workflow 的学习 job：`experience_reconciled`，`applied=5`、`rejected=0`，**未再出现上一轮的 `EXPERIENCE_COMPARISON_RETRY_CONTEXT_TOO_LARGE` 中断**，证明跨 Episode Claim 比较重试预算修复在真实链路生效。
- 跨条件验证：`observedDistinctConditions=2`、`observedDistinctWorkflows=2`、`sourceEpisodeCount=2`（要求均为 5，故 `crossConditionValidation.passed=false`）；Claim 支持：4 条 Claim 获 2 个 Workflow 支持，1 条 strategy Claim 获 1 个 Workflow 支持且另 1 个为 `insufficientEvidence`。
- 验证检查：`has_claims`、`claims_have_episode_evidence`、`strategy_has_executed_evidence`、`verification_maps_work_verification`、`no_contradiction` 通过；`independent_workflow_reproduction`（2/3）、`claims_have_independent_workflow_support`、`episode_outcome_ok`（2 个 Workflow）未通过，符合诊断模式仅 2 Workflow 的预期。
- 经验结构：`complete=true`、`score=1`、`missing=[]`；manualCapabilityAgnosticMethodExperience `complete=true`（score 1）；Capability 可用 4/4（`repository.search`→`file.search` × 1；`repository.read`→`file.read` × 3）。
- 权限审计：`TOOL_TASK_ACCESS_DENIED`，tool `file.read`，path `docs/incidents/INC-5123/incident-report.md`，runId/traceId `adaf07b2-16a7-45ed-a533-37af495b8f5f`，`auditRowPersisted=true`、`linkedToAgentRun=true`、`linkedToTrace=true`。
- 闭环成本：`durationMs=112130.516`、`modelCalls=6`、`inputTokens=29497`、`outputTokens=19530`、`servedModels=["deepseek-flash"]`。
- 夹具经验隔离：`quarantinedFixtureExperienceIds=["10b8f89c-ca21-4954-8853-a873799050b2","31273ddf-2a54-4718-9f81-5833ef0bc570"]`。

## Benchmark 与探针状态

- `summaries=[]`、`byCategory={}`、`records=0`；诊断模式跳过完整迁移 benchmark（`automaticLearningTrack.skipped=true`）。
- `positiveReuse=null`、`negativeTransfer=null`：闭环经验未达 `verified`，探针未执行（诊断模式设计）。
- 适用性与排除条件已生成：`applicability` 含只读事故恢复分析条件、`frontmatter incident_id` 的 `INC-` 前缀选择与 `runtimeMatch`（matchPhrases/requiredTerms/excludedTerms）；`exclusions` 明确不适用于执行修改/部署/回放任务。

## 本轮边界与说明

- 本轮为 diagnostic-only 定向诊断，不跑完整迁移 benchmark、不跑重复提炼，也不以 Verified 为通过条件。
- 两个 Workflow 后闭环保持 `candidate`，与仅运行 2 个 Workflow 的配置一致；未修改 Verified 门槛。
- 上一轮阻断的跨 Episode 比较上下文超预算问题本轮未复现，第二次 reconciliation 成功应用 5 条 Claim。
