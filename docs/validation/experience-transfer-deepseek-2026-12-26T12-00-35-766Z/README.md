# DeepSeek Experience Transfer 真实实验（2026-12-26 本地运行，UTC 2026-12-26T12:00Z）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 代码基线：`1427e98368fff004425110ee23a4ab07938f9758`
- fixture：`deepseek-experience-transfer-v13-audit-backed-decisions`
- 启动方式：PowerShell 下 `npm run experience:transfer:deepseek:safe-storage`
- 模型：请求与实际服务模型均为 `deepseek-flash`
- 配置：学习提取 5 次、独立生产工作流 5 个条件、迁移对照 C0 / E4 / E5、迁移类别 `adapt_transfer, negative_transfer_trap`、重复 1 次
- 退出码：`0`（`Benchmark child exited: 0`，`npm.cmd` `$LASTEXITCODE=0`）
- runId：`transfer-1798285961865`；generatedAt：`2026-12-26T11:52:41.865Z`
- 原始结果：`results.json`
- 完整控制台输出：`run-output.log`

## 总体结果

全部通过：

- 迁移对照 18/18 条记录通过（无 `runnerError`、无 `verifierError`、无失败类型）：
  - C0：6/6 通过，`strictPassRate=1`
  - E4：6/6 通过，`strictPassRate=1`，`decisionAccuracy=1`
  - E5：6/6 通过，`strictPassRate=1`，`decisionAccuracy=1`
- `adapt_transfer`（3 个案例）：C0/E4/E5 均 3/3 通过；E4、E5 均 3/3 决策 `adapt`，`planUseRate=1`，执行状态 `succeeded`
- `negative_transfer_trap`（3 个案例）：C0/E4/E5 均 3/3 通过；E4、E5 均 3/3 决策 `reject`，隔离后回退 `fallback_full_agent`
- 自动学习闭环：`automaticLearningLoop.ok=true`、`status=verified`、`validationStatus=verified`，9 项验证检查全部通过
  - Experience：`9ae36577-eba7-4ae7-a4b9-99cf648463b3`
  - `crossConditionValidation`：5 个独立条件 / 5 个独立工作流 / 5 个来源 Episode，2 条 strategy Claim 各获 5 个独立工作流支持
  - `positiveReuse.passed=true`、`negativeTransfer.passed=true`（`rejected` / `superseded_method_context`，权限探针被拒绝并写入审计：`TOOL_TASK_ACCESS_DENIED`、`auditRowPersisted=true`）
  - 学习提取 track：`independentlyVerifiedSeeds=5`、`attempts=5`、`successfulLearningRuns=5`
- 结构完整性：`manualStructuredExecutionExperience` complete=true（score 1）；`manualCapabilityAgnosticMethodExperience` complete=true（score 1）；legacy V3 风格 score 0.833（缺少 steps binding：`strategy.steps[0].binding`、`strategy.steps[1].binding`）

## E4 输出空间与恢复行为

- 本次 HEAD 将 E4 决策调用初始 `maxTokens` 提高到 1800，并在 `callPlanner` 中为 `finish_reason=length` 的空回答增加一次 `max(maxTokens*2, 1800)` 恢复调用；单 arm 失败会记录为失败而非中止全局，主流程异常也会写出失败版 `results.json`。
- 本次真实运行中所有 E4 决策调用第一次即以 1800 上限成功返回（各记录 `phaseMetrics.decision.modelCalls=1`、`retries=0`），未触发恢复调用，未出现 arm 失败，实验正常写出一份完整 `results.json`。

## 旧报告恢复与工作区

- 旧报告目录 `docs/validation/experience-transfer-deepseek-2026-12-19T11-10-16-034Z` 已从 `%TEMP%\starnight-preserve-experience-transfer-2026-12-19T11-10-16-034Z` 原样恢复；恢复后 `git status --short` 显示该旧目录与本次新生成目录，旧目录未混入新结果，也未纳入本次提交。

## 明确不包含

- 未修改仓库代码；重复次数为 1，属于单轮实测，不构成统计显著性结论。
- 未运行 Learning、Adaptation、WorkPlan 其他专项或完整测试集。
