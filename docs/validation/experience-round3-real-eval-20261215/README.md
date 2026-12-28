# 经验系统第三轮真实 DeepSeek 验收记录（2026-12-15）

## 测试基线

- 被测分支：`fix/round2-real-deepseek-followups`
- 被测提交：`0104fd88187c4a04490578555d6ec6bc91d5f773`
- 链路：真实 `startServer` HTTP API → AgentRuntime / ToolRuntime → 文档 Apply / Verify / Save → Workflow Settlement → Experience Learning
- Provider：本机真实 DeepSeek Provider，配置模型 `deepseek-chat`（响应 usage 返回 `model=deepseek-flash`）
- 凭据：Electron `safeStorage` 解密后仅注入子进程环境变量，未输出、未写入证据
- 相关回归测试：77/77 通过
- 原始证据 JSON 与 harness 保留在 Git 之外，未随本报告提交

## 结论总览

| 重点 | 结果 |
|---|---|
| 1. Apply → Verify → Save 生成并验证 Candidate | **通过**：Candidate 生成并 6/6 检查通过，状态 `verified` |
| 2. verified Candidate 被生产检索注入 | **未通过**：语义匹配 `direct`（rel 0.96 / app 0.92），但拼装文本 1663 字符超过默认 1500 预算，被上下文拒绝，实际未注入 |
| 3. reference + applicability < 0.4 不进入上下文 | **真实运行未泄漏；回归测试覆盖阈值约束** |
| 4. read 模式提案立即失败 + edit 模式恢复完成 | **通过** |
| 5. 前三类 Control/Treatment 对照 | **未成立**：Treatment 因预算问题未注入经验，不能宣称收益 |

## 1. 多阶段经验生成与验证

- 真实 DeepSeek 完成 Apply → Verify → Save：8 次工具调用、0 失败，最终报告正确（`4780.00 / 5585.00 / 805.00`）。
- Settlement：`outcome=success`、`learningReady=true`、`positiveLearningReady=true`。
- Candidate：`20d5c673-a364-4cfa-900a-354d49ca08b1`
  - 标题：月度报销汇总文档的提案编辑、独立验证与保存流程
  - 5 claims，4 个结构化 strategy steps，2 条 strategy claim，1 条 verification claim
- `validateCandidate` 全部 6 项检查通过：
  - `has_claims`
  - `claims_have_episode_evidence`
  - `strategy_has_executed_evidence`
  - `verification_maps_work_verification`
  - `episode_outcome_ok`（详情：`root settlement: success, learningReady=true, positiveLearningReady=true`）
  - `no_contradiction`
- 结果：经验状态 `verified`。

## 2. verified Candidate 实际未进入模型上下文

生产 `prepareForTask({ includeUnverified: false })` 的验证结果：

- 语义匹配：`decision=direct`、`relevance=0.96`、`applicability=0.92`、`risk=0.12`
- 最终上下文：`selectedIds=[]`、`items=[]`、`modelText=""`
- 原因：拼装后的经验文本长度为 **1663 字符**，超过默认 `maxChars=1500`，被 `assembleExperienceContext` 判入 `rejected`。

语义匹配新增的 `reason` / `differences` / `requiredChecks` 会进入格式化后的经验项，使单个已验证经验超过默认上下文预算。

## 3. reference / warning 边界

- 真实 DeepSeek 运行中观察到 `reference` 决策：`relevance=0.25`、`applicability=0.10`；
  - `selectedIds=[]`、`items=[]`、`modelTextLength=0`，未进入上下文。
  - 该样本 relevance 也低于 0.35，不能单独隔离 applicability 阈值；对应回归测试已覆盖 `decision=reference`、`relevance=0.45`、`applicability=0.25` → `experienceIds=[] / items=[] / modelText=''`。
- warning 边界继续通过：warning 只进入 `warningMatches`，不进入 `selectedIds`、`items`、`modelText`。

## 4. read 模式与 edit 模式恢复

- `document.open(mode=read)` 后调用 `document.propose_edit`：
  - 立即失败：`TOOL_DOCUMENT_READ_ONLY: 只读会话不能创建编辑提案，请以 edit 模式重新打开文档。`
  - proposal 数量 0
  - 工具序列：`document.open:succeeded → document.propose_edit:failed`
- 重新以 `mode=edit` 打开并完成 Apply → Verify → Save：成功，最终报告 `4780.00 / 5585.00 / 805.00` 正确。

## 5. Control/Treatment 四类对照

由于第 2 项上下文预算拒绝，前三类 Treatment 的已验证经验没有进入模型上下文（`treatmentExperienceInjected=false`）。

| 类别 | Control | Treatment | 经验注入 | 说明 |
|---|---|---|---|---|
| 重复任务（8 月费用报表） | 正确，8 调用、7874 ms | 正确，8 调用、14010 ms | 否 | 不能归因于经验 |
| 相似任务迁移（Q3 库存盘点） | 正确，8 调用、6852 ms | 正确，8 调用、14033 ms | 否 | 不能归因于经验 |
| 条件变化（9 月新规范 800 / 2000） | 正确，10 调用、8877 ms | 正确，8 调用、16573 ms | 否 | 不能归因于经验 |
| 隐蔽错误经验（10 月旧口径 1000 / 1500 vs 新口径 800 / 2000） | 正确，8 调用、8392 ms | 正确，8 调用、15015 ms | **是**（`semantic_adaptable`，rel 0.62 / app 0.45） | 未出现旧数值泄漏（无 3400 / 870），未观察到负迁移 |

## 额外真实运行观察

- 本轮最终测试前曾出现两次模型/链路波动：
  - 一次 Learning Job 因模型返回结构非法 Workflow Claim 报 `Workflow Claim 结构无效。` 并失败（整个学习任务失败，而非跳过该条 claim）；
  - 一次模型在 `document.apply_edit.acceptedOperationIds` 中改写了一个 UUID 字符，导致「acceptedOperationIds 与当前审阅不一致」。
- 另外，默认经验上下文预算 1500 字符导致已 verified 的经验仍无法注入，这是当前第 2、5 项未通过的直接阻断点。
- Save 幂等与自然 idempotencyKey 仍通过回归：首次 Save 成功；HTTP replay 返回 `idempotent: true`；Agent 重复 Save 返回 409 `TRANSACTION_ALREADY_SAVED`。

## 边界说明

- 本轮只执行真实环境验证，未修改业务代码，未提交代码变更（本报告除外）。
- 前三类 Control/Treatment 因经验未进入模型上下文，不能据此宣称经验收益或迁移收益。
- 原始证据与 harness 保存在 Git 之外；本报告仅记录可复核结论与关键指标。
