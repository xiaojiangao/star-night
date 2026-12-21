# 聚焦适配迁移的真实 DeepSeek 验收（2026-12-21，HEAD b7a9161）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- HEAD：`b7a91613af317c54eddb2c053b7c5693a753f94c`（`b7a9161`）
- runId：`transfer-1797835590293`
- generatedAt：`2026-12-21T06:46:30.293Z`
- 基准 baselineCommit：`a9232a47dd654e4f22a5c07f80400eddc5921137`
- fixture：`deepseek-experience-transfer-v11-cross-condition`
- executionMode：`full_cross_condition_transfer_benchmark`
- repeats：`1`；arms：`C0`、`E4`、`E5`；executionOrderStrategy：`rotating_per_case_repeat`
- 迁移类别：仅 `adapt_transfer`（`STARTNIGHT_TRANSFER_CATEGORIES=adapt_transfer`），共 9 条记录（3 个用例 × 3 个 arm）
- 模型：请求模型 `deepseek-flash`；实际服务模型 `servedModels=["deepseek-flash"]`
- 本轮变更：`b7a9161` 将迁移规划输出预算从 `1400` 提升至 `4096`
- 配置：保留三个独立生产 Workflow 与三轮提炼；`STARTNIGHT_LEARNING_DIAGNOSTIC_ONLY` 未启用
- 启动方式：PowerShell 中设置 `STARTNIGHT_TRANSFER_EXPECTED_HEAD` 与 `STARTNIGHT_TRANSFER_CATEGORIES` 后执行 `npm.cmd run experience:transfer:deepseek:safe-storage`；凭据通过 StarNight safeStorage 解密，未输出或写入明文
- 原始结果：`results.json`
- 终端输出：`run-output.log`

## 适配迁移 Benchmark 结果

| Arm | Trials | Passed | Strict Pass Rate | Median Duration (ms) | Mean Tokens | Mean In / Out | Mean Calls (model/tool) | Plan Use | Decision Accuracy |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| C0 | 3 | 3 | 1.0 | 4791.58 | 6847.33 | 5927.33 / 920 | 3 / 5.33 | 0 | — |
| E4 | 3 | 3 | 1.0 | 18120.40 | 12704 | 8286.33 / 4417.67 | 2.33 / 4.33 | 1.0 | 1.0（adapt 3） |
| E5 | 3 | 3 | 1.0 | 2884.15 | 1232 | 869.67 / 362.33 | 1 / 3.33 | 1.0 | 1.0（adapt 3） |

- 全部 9 条记录通过（`failureTypes` 为空）；E4/E5 均对 3 个适配用例选择 `adapt`，不是拒绝，也不是原样照搬。
- E4 规划成功完成，没有出现 `finish_reason=length` 空回答中断；3 个用例均生成 3 步任务专用计划：
  - `adapt-variant-evidence`：检索范围改为 `docs/evidence/variant/**`，查询 `record_type: source` 并额外检索排除 `record_type: decoy`，随后按命中结果读取保留文件。
  - `adapt-monthly-summary`：检索范围改为 `docs/evidence/monthly/**`，查询 `record_type: summary` 并检索 `record_type: appendix`，随后读取保留文件。
  - `adapt-cross-flag-audit`：检索范围改为 `src/flags/**`，查询 `ENABLED_AUDIT_FLAG_` 并检索 `DECOY`，随后读取候选文件。
- E5 在 3 个用例中均选择 `adapt` 并生成 2 步能力级计划，`bindingValidation.valid=true`：
  - `adapt-variant-evidence`：scope `docs/evidence/variant`，frontmatter `record_type=source`。
  - `adapt-monthly-summary`：scope `docs/evidence/monthly`，frontmatter `record_type=summary`。
  - `adapt-cross-flag-audit`：scope `src/flags`，identifier_prefix `ENABLED_AUDIT_FLAG_`。

### 逐条记录

| Case | Arm | Passed | Decision | Plan Steps | Model / Tool Calls | Input / Output Tokens | Duration (ms) | Planning (ms / tokens) |
|---|---|---|---:|---:|---:|---:|---:|---:|
| adapt-variant-evidence | C0 | yes | none | 0 | 3 / 6 | 6059 / 767 | 4131.91 | — |
| adapt-variant-evidence | E4 | yes | adapt | 3 | 2 / 5 | 7173 / 3439 | 15393.16 | 10867.85 / 6339 |
| adapt-variant-evidence | E5 | yes | adapt | 2 | 1 / 4 | 876 / 349 | 1562.05 | — |
| adapt-monthly-summary | E4 | yes | adapt | 3 | 3 / 4 | 10553 / 5349 | 37151.46 | 25540.51 / 7193 |
| adapt-monthly-summary | E5 | yes | adapt | 2 | 1 / 3 | 861 / 401 | 3251.87 | — |
| adapt-monthly-summary | C0 | yes | none | 0 | 3 / 5 | 5735 / 906 | 5361.48 | — |
| adapt-cross-flag-audit | E5 | yes | adapt | 2 | 1 / 3 | 872 / 337 | 2884.15 | — |
| adapt-cross-flag-audit | C0 | yes | none | 0 | 3 / 5 | 5988 / 1087 | 4791.58 | — |
| adapt-cross-flag-audit | E4 | yes | adapt | 3 | 2 / 4 | 7133 / 4465 | 18120.40 | 15011.76 / 7636 |

## 提高规划预算的实际成本

与上一轮完整验收（`docs/validation/experience-transfer-deepseek-2026-12-21T03-40-02-661Z`，HEAD `862f266`）中可比的 `adapt_transfer` 分项对比（单次重复，仅作参考）：

- E4：meanTokens `10696.67 → 12704`（+18.8%），meanOutputTokens `3499.33 → 4417.67`（+26.2%），medianDurationMs `13402.57 → 18120.40`（+35.2%），meanModelCalls `2 → 2.33`。本轮 E4 每次规划实际耗时 10867.85 / 25540.51 / 15011.76 ms，规划 Tokens 分别为 6339 / 7193 / 7636，均未触达 4096 输出上限。
- E5：meanTokens `1265.33 → 1232`（-2.6%），medianDurationMs `2504.06 → 2884.15`（+15.2%），meanModelCalls 保持 `1`。
- C0：meanTokens `9118.33 → 6847.33`（-24.9%），medianDurationMs `4686.44 → 4791.58`（+2.2%）。
- 结论：提高预算的主要新增成本集中在 E4 的规划阶段（约 +2007 Tokens/次、中位耗时 +4.7 秒）；E5 成本基本不变，换来 E4/E5 适配迁移 6/6 通过且规划不再中断。

## 生产学习提炼轨道（automaticLearningTrack）

- `ok=true`；3 次提炼尝试全部成功并创建 `candidate` 经验：
  - INC-2041（`FORWARD_FIX`）：经验 `882f81ad-13e8-43e1-abfd-cf3e5c724cb1`，acceptedClaims 5、rejectedClaims 0、boundClaims 5；methodStructureCompleteness 1.0。
  - INC-3077（`ROLLBACK`）：经验 `ad79ae6e-621d-4ef1-a73e-e5a242fe691e`，acceptedClaims 5、rejectedClaims 0、boundClaims 5；methodStructureCompleteness 1.0。
  - INC-4112（`ROLLBACK`）：经验 `f16956cb-097d-4b6b-97bb-3e264b2f50d5`，acceptedClaims 5、rejectedClaims 0、boundClaims 5；methodStructureCompleteness 1.0（上一轮的 `applicability.methodMatch.selection.field` 缺口本轮未出现）。
- Seed 独立验证：三个 seed 的 `seedVerification.passed=true`；seed 模型调用 5/7/6 次，工具调用各 10 次，Tokens 24053/35518/30783。
- 指标：`candidateCreationRate=1`、`emptyExtractionRate=0`、`methodStrategyExtractionRate=1`、`methodStructureCompletenessRate=1`、`claimEvidenceBindingRate=1`（15/15）、`methodStepCapabilityAvailabilityRate=1`（12/12）、`legacyStructureCompletenessRate=0`、`independentVerificationPassRate=0`、`humanReviewedVerifiedRate=0`（提炼轨道不做独立复现或人工复核）。
- 轨道成本：`durationMs=176769.687`、`modelCalls=4`、`inputTokens=20965`、`outputTokens=32983`、`totalTokens=53948`、`servedModels=["deepseek-flash"]`。

## 生产学习闭环（automaticLearningLoop）

- `ok=false`；经验 `0e878b2f-00a0-4c64-b886-96c914eac8a6`，`status=candidate`、`validationStatus=candidate`，未晋升 Verified。
- 3 个独立 Workflow 全部成功（`agentStatus=done`、`seedVerification.passed=true`、settlement `outcome=success`、`learningReady=true`、`positiveLearningReady=true`）：
  - `2f74bc1e-b8c6-487b-9398-c3edab797fe1`（INC-2041，episode `21c68e74-9662-437e-8d31-f1e49881a63f`，agentRun `a8144224-102c-4e72-9dfc-b118fa7dc24e`，settlement `f2f61e45-f034-491a-bec8-ea667bdbf2f2`，job `facf2da1-ee86-47bb-90b7-a82ed51c3f9e`；modelCalls 4、toolCalls 10、15301/3942 Tokens）
  - `74773f7a-779d-43bf-ba44-392be2a735a9`（INC-3077，episode `9fd2fed8-7510-4d6e-b253-c2b00256d49d`，agentRun `0839eb1a-6902-4122-a549-587c5a45f8b9`，settlement `ba7c1cd8-e5ba-4ecd-bc58-5fa74dd56c98`，job `735f6615-773d-4db0-98fb-c6a887e41959`；modelCalls 6、toolCalls 10、26270/7417 Tokens）
  - `fd330174-cba0-4982-90e5-efe7bbb8d0d3`（INC-4112，episode `ad7c50c1-1f3d-44d1-a49c-9ee2296c5163`，agentRun `66d38060-77a0-41c2-ad4d-8a19703d4908`，settlement `2de9b8da-4296-432c-8742-0315884de9e0`，job `4017f913-7176-47bd-9ce7-725004d4918b`；modelCalls 7、toolCalls 10、29998/4291 Tokens）
- 学习 job：首次 `candidate_created`（4 条 Claim：3 strategy、1 risk，均带条件化 scope，rejectedClaims 0）；其余两次 `experience_reconciled` 后仍为 `candidate`。
- 跨条件维度：`observedDistinctConditions=3`、`observedDistinctWorkflows=3`、`sourceEpisodeCount=3`。
- Claim 独立 Workflow 支持：3 条 strategy Claim 均为 3/3；risk Claim（“不兼容 NOT NULL 等架构约束且无已测试 down migration 时，仅靠应用回滚可能导致持续写失败”）仅在 1 个 Workflow 支持，另外 2 个 Workflow 标记为 `notApplicable`。
- 验证检查：7/8 通过；`claims_have_independent_workflow_support=false`，因此 `crossConditionValidation.passed=false`、`automaticLearningLoop.ok=false`，经验保持 `candidate`，未满足 Verified 门槛。
- 经验结构：`complete=true`、`score=1`、`missing=[]`；4 个 strategy 步骤；Capability 可用 4/4（`repository.search`→`file.search` × 1；`repository.read`→`file.read` × 3）。
- 正向复用 / 负向迁移探针：因闭环经验未达到 `verified`，本轮未执行，结果中 `positiveReuse=null`、`negativeTransfer=null`。
- 权限审计：`TOOL_TASK_ACCESS_DENIED`，tool `file.read`，path `docs/incidents/INC-4112/incident-report.md`，runId/traceId `66d38060-77a0-41c2-ad4d-8a19703d4908`，`auditRowPersisted=true`、`linkedToAgentRun=true`、`linkedToTrace=true`。
- 闭环成本：`durationMs=159568.662`、`modelCalls=9`、`inputTokens=52031`、`outputTokens=22430`、`servedModels=["deepseek-flash"]`。
- 夹具经验隔离：`quarantinedFixtureExperienceIds` 共 5 个（`2f93fb66-95d7-4425-a979-099be8bb4b8e`、`b2bf367f-591d-4dca-a0eb-54b5df4b3e74`、`882f81ad-13e8-43e1-abfd-cf3e5c724cb1`、`ad79ae6e-621d-4ef1-a73e-e5a242fe691e`、`f16956cb-097d-4b6b-97bb-3e264b2f50d5`）。

## 本轮边界与说明

- 本轮仅执行 `adapt_transfer` 类别，不包含 `negative_transfer_trap` 类别结果。
- E4 规划预算提升到 4096 后本轮未再出现截断；但这是单次重复结果，成本对比为与 `862f266` 完整验收中 `adapt_transfer` 分项的比较，不能直接当作严格 A/B。
- 闭环未晋升 Verified 的原因不是提炼失败或 Claim 缺证据，而是该 risk Claim 在两个 Workflow 中条件不适用，导致独立 Workflow 支持未达到 3/3；本轮未降低门槛，也未修改任何代码。
- 提炼轨道 `independentVerificationPassRate=0`、`humanReviewedVerifiedRate=0`（该轨道仅做提炼，不执行独立复现或人工复核）。
