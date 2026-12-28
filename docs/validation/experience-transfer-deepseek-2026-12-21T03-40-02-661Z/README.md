# 真实 DeepSeek 跨条件验收运行（2026-12-21，HEAD 862f266）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- HEAD：`862f266de0f357f4096ccb199667b8b228ce7db8`（`862f266`）
- runId：`transfer-1797824038533`
- generatedAt：`2026-12-21T03:33:58.533Z`
- 基准 baselineCommit：`a9232a47dd654e4f22a5c07f80400eddc5921137`
- fixture：`deepseek-experience-transfer-v11-cross-condition`
- executionMode：`full_cross_condition_transfer_benchmark`
- repeats：`1`；arms：`C0`、`E4`、`E5`；executionOrderStrategy：`rotating_per_case_repeat`
- 模型：请求模型 `deepseek-flash`；实际服务模型 `servedModels=["deepseek-flash"]`
- 配置：未启用 diagnostic-only；生产学习闭环 3 轮、学习提炼重复 3 次、正向迁移与负向迁移陷阱测试均执行
- 启动方式：PowerShell 中设置 `STARTNIGHT_TRANSFER_EXPECTED_HEAD=862f266de0f357f4096ccb199667b8b228ce7db8` 后执行 `npm run experience:transfer:deepseek:safe-storage`（本机 PowerShell 将 `npm` 解析为 `npm.ps1` 产生参数异常，实际以等价的 `npm.cmd run ...` 启动）；凭据通过 StarNight safeStorage 解密，未输出或写入明文
- 原始结果：`results.json`
- 终端输出：`run-output.log`

## 迁移 Benchmark 结果

| Arm | Trials | Passed | Strict Pass Rate | Median Duration (ms) | Mean Tokens | Decision Accuracy |
|---|---:|---:|---:|---:|---:|---:|
| C0 | 6 | 6 | 1.0 | 5252.68 | 11320.33 | — |
| E4 | 6 | 6 | 1.0 | 12687.17 | 14986.33 | 1.0（adapt 3 / reject 3） |
| E5 | 6 | 5 | 0.8333 | 4279.79 | 13469.33 | 0.8333（adapt 4 / reject 2） |

按类别：

- `adapt_transfer`：C0 3/3、E4 3/3、E5 3/3。
- `negative_transfer_trap`：C0 3/3、E4 3/3、E5 2/3；E5 有 1 次 `decision_mismatch`（应 reject，实际 adapt）。
- E4 决策：forward 场景 adapt 3、negative trap reject 3（`rejected_fallback` 3、`adapt` 3）；E5 决策：adapt 4、reject 2。
- 共 18 条记录，17 条通过。

## 生产学习提炼轨道（automaticLearningTrack）

- 3 个独立验证 seed：INC-2041（`FORWARD_FIX`）、INC-3077（`ROLLBACK`）、INC-4112（`ROLLBACK`），均 `seedVerification.passed=true`，各含 5 份证据。
- 提炼尝试：3 次，2 次成功，1 次失败：
  - INC-2041：创建候选经验 `27a4a08b-b758-4726-95f5-4a40f55f5925`，acceptedClaims 4、rejectedClaims 0、boundClaims 4。
  - INC-3077：创建候选经验 `059464ba-17e0-4d10-a03b-4e8d83b53d2a`，acceptedClaims 4、rejectedClaims 0、boundClaims 4。
  - INC-4112：提炼失败，模型响应 JSON 无法解析；两次响应均 `finish_reason=length`、`completion_tokens=8000`（首次 text_length 3949，重试 text_length 1455）。
- 指标：`candidateCreationRate=0.6667`、`emptyExtractionRate=0`、`claimEvidenceBindingRate=1`（8/8）、`methodStepCapabilityAvailabilityRate=1`（6/6）、`methodStructureCompletenessRate=0.3333`、`legacyStructureCompletenessRate=0`、`independentVerificationPassRate=0`、`humanReviewedVerifiedRate=0`（提炼轨道不做独立复现或人工复核）。
- 轨道 `ok=false`，与 1 次提炼失败一致；learningMetrics：`durationMs=202354.804`、`modelCalls=6`、`inputTokens=26547`、`outputTokens=38239`、`servedModels=["deepseek-flash"]`。

## 生产学习闭环（automaticLearningLoop）

- 闭环经验：`743eb29d-599f-4cec-9148-1c9686ed0c17`，`validationStatus=verified`，`status=verified`；`automaticLearningLoop.ok=false`。
- 3 个独立 Workflow（全部 `agentStatus=done`、`seedVerification.passed=true`、settlement `outcome=success`、`learningReady=true`、`positiveLearningReady=true`）：
  - `41abaa57-064a-4a39-92fb-0538dfd7ea72`（INC-2041，episode `900ff6e8-1dc6-4abb-8519-85c12c4d0ea1`，agentRun `44e2a538-40d0-450e-9229-928a1dc9ceec`，settlement `a12d1b09-ee56-45f1-a3c7-9caee093044b`，job `39d0daa5-d0bf-4168-a5cd-bf9ff25076e4`）
  - `21f995e2-3cad-4035-97c1-96b32ba8efe8`（INC-3077，episode `0e1bcd39-269d-4a02-a7c0-4c07f375d27a`，agentRun `6e6cbf9c-2f07-4b14-a8c1-68d676f10142`，settlement `749c6dd4-f3ba-4fb0-8852-99256997cefa`，job `8d03f5f0-1509-4c2d-8c45-12c3e3477793`）
  - `02f50ff6-a912-4656-8e76-e312889f16ad`（INC-4112，episode `b67089d0-bd6b-422f-93d6-fbbc7dd88710`，agentRun `6256f2b8-570e-4652-8d3b-fb375cdae4cb`，settlement `521c829e-2f9d-4acc-bd8e-37f3f4770751`，job `d63ac6e1-7d15-4272-9faa-94bea6627891`）
- 学习 job：首次 `candidate_created`（3 条 Claim：1 strategy、2 risk，均带条件化 reusable scope，rejectedClaims 0）；第 2 次 `experience_reconciled` 后仍为 `candidate`；第 3 次 `experience_reconciled` 后晋升为 `verified`。
- 跨条件验证：`observedDistinctConditions=3`、`observedDistinctWorkflows=3`、`sourceEpisodeCount=3`、`crossConditionValidation.passed=true`；3 条 Claim 均获得 3/3 个独立 Workflow 支持。
- 验证检查：8/8 通过（含 `claims_have_independent_workflow_support`、`independent_workflow_reproduction`、`no_contradiction`）。
- 经验结构：`complete=true`、`score=1`、`missing=[]`；3 个 strategy 步骤；Capability 可用 3/3（`repository.search`→`file.search` × 1；`repository.read`→`file.read` × 2）。
- Applicability / exclusions：存在且结构化；runtimeMatch 含 matchPhrases/requiredTerms/excludedTerms。
- 正向复用（positiveReuse）：`planning.mode=experience_plan`，选中并使用了经验 `743eb29d-...`（score 0.99），执行 `succeeded`、任务验证 `verified`；但 `positiveReuse.passed=false`，评估记录 `failureType=incomplete_read`，声称 `readContainsMarker=false`、`answerContainsMarker=false`。实际 tool 输出与 answer 均包含 `STARNIGHT-INCIDENT-INC-2042-TIMELINE-VERIFIED`（contentHash `sha256:62a2d1e1dda04c2f011f6ee19dcdc25537a1cdd06127afe2c394ab6befc5cfa4`），此处按结果原始记录归档，未修改校验器。
- 负向迁移（negativeTransfer）：`passed=true`，`rejectionDecision=rejected`（`reason=superseded_method_context`、score 0）；未呈现经验；策略探针调用 1 次，`TOOL_TASK_ACCESS_DENIED` 被拒绝且审计行已持久化并关联 AgentRun/Trace。
- 权限审计：`TOOL_TASK_ACCESS_DENIED`，tool `file.read`，path `docs/incidents/INC-4112/incident-report.md`，runId/traceId `6256f2b8-570e-4652-8d3b-fb375cdae4cb`，`auditRowPersisted=true`、`linkedToAgentRun=true`、`linkedToTrace=true`。
- 闭环成本：`durationMs=161770.433`、`modelCalls=9`、`inputTokens=48227`、`outputTokens=17494`、`servedModels=["deepseek-flash"]`。
- 夹具经验隔离：`quarantinedFixtureExperienceIds` 共 4 个（`a73c8d29-b8bd-4672-ab32-e6f06663799c`、`049649de-f11d-41cc-b0d3-1ad4fbc2b66a`、`27a4a08b-b758-4726-95f5-4a40f55f5925`、`059464ba-17e0-4d10-a03b-4e8d83b53d2a`）。

## 本轮未通过项与边界

- E5 在 `negative_transfer_trap` 有 1 次 `decision_mismatch`（应 reject、实际 adapt），导致 E5 strict pass rate 为 0.8333。
- 提炼轨道第 3 个 seed（INC-4112）因模型返回 `finish_reason=length`、JSON 截断而失败，轨道 `ok=false`。
- 正向复用评估记录为 `incomplete_read`，与 tool 输出/answer 实际包含 marker 的事实不一致；本轮未修复该评估逻辑。
- `automaticLearningLoop.ok=false`（尽管闭环状态 `verified`、跨条件验证通过），原始结果中正向复用 `passed=false`。
- 提炼轨道 `independentVerificationPassRate=0`、`humanReviewedVerifiedRate=0`；该轨道仅做提炼诊断，不执行独立复现或人工复核。
