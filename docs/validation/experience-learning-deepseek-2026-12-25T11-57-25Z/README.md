# DeepSeek 完整学习闭环整合验收（2026-12-25 本地运行，UTC 2026-12-25T11:57Z）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 代码基线：`d05bc598705d9876a6bc938addd475250bcc2a44`
- 启动方式：PowerShell 下 `npm run experience:learning:deepseek:safe-storage`
- 测试文件：`tests/experience-deepseek.integration.test.mjs`（完整运行两个测试用例）
- 模型：`deepseek-flash`
- 凭据：本机 Electron safeStorage 解密后仅注入子进程环境变量，未输出、未写入仓库
- 总耗时：84451.1703ms（用例 1：29910.045ms；用例 2：54315.5108ms）
- 完整输出：见同目录 `run-output.log`

## 总体结果

通过（测试退出码 0，2 pass / 0 fail）。

1. `live DeepSeek does not create an ungrounded Candidate from a routine single-read Episode`：通过。
   - 单次读取 Episode 不会形成可复用 Verified 经验：要么 `episode_retained` / `not_candidate`（`empty_extraction`，无 Experience），要么仅创建证据绑定的 Candidate；
   - 仅有单一读取回执时 `independent_workflow_reproduction` 与 `strategy_claims_have_complete_method_steps` 均为 false，Candidate 不会晋升。
2. `live DeepSeek learns from one settled workflow and promotes only after independent workflow reproduction`：通过。
   - Experience：`ea6b1b40-77b5-4834-b8c3-93a8824a212f`，最终 `status: verified`
   - 策略 Claim（1 条）：`先检索定位周报汇总与原始明细来源，再读取已定位内容供逐项明细及统计窗口核对，整个排查过程保持只读。`
   - 复现 Episode：`2773afc9-de68-4afc-b025-fb0d23afb735`、`f79b0ced-011d-4bf5-8904-155c1a2c87b2`
   - 三个独立成功工作流：`50f5abb3-57b6-47de-9dce-89a2a562ce1e`、`d44d9a8e-2f26-4d73-89ce-d43c05092214`、`7b51be5c-78a4-4a31-9940-9dbbb8f6cfa7`

## 校验结论

晋升门禁：

- 第 1 轮复现：2 个独立成功工作流，`independent_workflow_reproduction=false`（缺少 1 个），`claims_have_independent_workflow_support=false`，保持 `candidate`。
- 第 2 轮复现：3 个独立成功工作流，`independent_workflow_reproduction=true`、`claims_have_independent_workflow_support=true`（`workflowCount=3, requiredWorkflowCount=3, missingWorkflowCount=0`）、`episode_outcome_ok=true`，晋升 `verified`。
- `strategy_claims_have_complete_method_steps=true`：`linkedStepCount=2, completeStepCount=2, uniqueExecutedEvidenceCount=2`。

自动学习 Experience 的 Runtime 使用：

- 模型审查适配（`modelReviewedAdaptation`）：
  - `mode: experience_plan`，`modelReview: true`，`providerCalls: 1`，模型用量 input 2507 / output 3083 tokens
  - 决策：`selected` / `model_reviewed_adaptation`，`score: 0.82`、`risk: 0.15`
  - `requiredChecks`：
    - `file_search_nonempty` → 步骤 `locate-report-sources`（基于源步骤 `step-1` 的 `file.search` 能力）
    - `file_read_current_task_input` → 步骤 `read-report-evidence`（基于源步骤 `step-2` 的 `file.read` 能力）
  - 执行：`executionStatus: succeeded`，`adaptationVerification.passed: true`，证据为 `adaptation_check:file_search_nonempty:locate-report-sources:tool_call:980d1d2c-3191-4685-a53c-ef607767a2db` 与 `adaptation_check:file_read_current_task_input:read-report-evidence:tool_call:6333cc18-a893-4160-aba7-d5cba26308aa`
  - `outcome: success`，`verification: verified`，工具调用 2 次，模型调用 1 次，使用的 Experience 为 `ea6b1b40-77b5-4834-b8c3-93a8824a212f`
- 完全匹配直接复用（`directReuse`）：
  - `mode: experience_plan`，`executionStatus: succeeded`，`toolCalls: 2`，`inputTokens: 0`，`outputTokens: 0`，`experienceIdsUsed: ["ea6b1b40-77b5-4834-b8c3-93a8824a212f"]`（模型调用数为 0）

## 明确不包含

- 未修改仓库代码；本轮为真实模型整合验收运行
- 未运行 Learning 以外的 Transfer/Adaptation/WorkPlan 专项或完整测试集
- 未保存机器可读 `results.json`（本测试仅输出控制台 trace 与 TAP/spec 结果）
