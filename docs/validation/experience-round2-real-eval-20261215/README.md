# 经验系统下一轮真实 DeepSeek 验收记录（第 2 轮，2026-12-15）

## 测试基线

- 被测分支：`feat/experience-quality-hybrid-retrieval`
- 被测提交：`1f9b08f36a476cc60cf942d7184c34360aa0594f`
- 链路：真实 `startServer` HTTP API → AgentRuntime / ToolRuntime → 文档 Apply / Verify / Save → Workflow Settlement → Experience Learning
- Provider：本机真实 DeepSeek Provider，配置模型 `deepseek-chat`（响应 usage 返回 `model=deepseek-flash`）
- 凭据：Electron `safeStorage` 解密后仅注入子进程环境变量，未输出、未写入证据
- 分支回归测试：相关测试 56/56 通过
- 原始证据 JSON 与 harness 保留在 Git 之外，未随本报告提交

## 结论总览

| # | 测试项 | 结果 |
|---|---|---|
| 1 | 普通只读任务连续 5 次 | **通过**：5/5 `not_candidate` / `episode_retained`，Experience 0，文件未变化 |
| 2 | 排除条件 / warning 边界 | **通过**：warning 只进入 `warningMatches`，不进入 `selectedIds` / `items` / 模型上下文 |
| 3 | Apply → Verify → Save 多阶段成熟 | **部分通过**：Root Settlement outcome 检查通过；整体仍因 `verification_maps_work_verification` 失败停在 `candidate` |
| 4 | 自然 idempotencyKey Save + 重复调用幂等 | **保存成功 + 回放幂等通过**；Agent 重复 Save 返回 409 `TRANSACTION_ALREADY_SAVED` |
| 5 | 非 JSON 一次重试 / 连续失败安全退出 | **通过**：一次重试成功；连续两次失败抛 `EXPERIENCE_MODEL_NO_JSON`，无 FTS 回退 |
| 6 | 四类 Control / Treatment 对照 | **未完整成立**：三类 Treatment 因经验仍是 candidate 未注入；隐蔽错误经验已注入且未观察到负迁移 |

## 1. 普通只读任务连续 5 次

5 次真实只读 Workflow 的工具均只有只读工具（`file.read` / `document.open`），全部：

- `learned.status = not_candidate`
- `operation = episode_retained`
- `reason = no_reusable_signal`
- `qualityAssessment.limitations` 包含 `ordinary_read_only_workflow_not_reusable`
- 项目 Experience 数为 0，文件哈希未变化

## 2. 排除条件 / warning 边界

使用构造的已验证经验（含明确排除条件），对 5 条查询调用真实 DeepSeek 语义匹配：

- 真实模型在 `exclusion_no_approval`、`exclusion_skip_proposal` 上返回 `warning`；
- `warningMatches` 记录风险元数据；
- 最终 `selectedIds = []`、`items = []`、`modelText = ""`，warning 未进入可操作上下文；
- 正向查询 `positive_apply_stage` 正常 `direct` 注入（relevance 0.9 / applicability 0.9）。

额外观察：同分支早前一次真实运行中，`reference` 决策（relevance 0.45 / applicability 0.25）曾因过滤条件 `decision === 'reference' || applicability >= 0.4` 绕过适用性阈值进入上下文；本次最终运行因 relevance 0.20 未触发，但该代码路径仍存在。

## 3. 多阶段经验成熟（Apply → Verify → Save）

- 真实 DeepSeek 完成 Apply → Verify → Save，最终报告正确：`4780.00 / 5585.00 / 805.00`
- Settlement：`outcome=success`、`learningReady=true`、`positiveLearningReady=true`
- Learning Job：`candidate_created`
- Candidate：`0b06571a-cfc5-4a31-a87e-3f7f77f9565b`
  - 7 claims，4 个结构化 strategy steps，2 条 strategy claim，1 条 causal claim
- `validateCandidate` 检查结果：
  - `episode_outcome_ok = true`，详情 `root settlement: success, learningReady=true, positiveLearningReady=true`（本次修复生效）
  - **唯一失败项**：`verification_maps_work_verification = false`（2 条 verification claims）
    - 其中一条「document.apply_edit 成功后产生状态为 applied 的编辑事务」被模型归为 `verification` claim，但证据仅引用 `edit_transaction` / `tool_call`，不含 `edit_verification` / `work_verification` / `verification` 来源
  - 其他检查（has_claims、claims_have_episode_evidence、strategy_has_executed_evidence、no_contradiction）均通过
- 结果：经验状态仍为 `candidate`，未成熟为 `verified`

## 4. Save 幂等与自然 idempotencyKey

- 模型自然生成不同的幂等键：
  - Apply：`apply-52ed0f96-expense-2026-07`
  - Save：`monthly-expense-report-2026-07-save-c627dd98-6c62-4990-9c85-5b512d7022bd`
- 首次 Save 成功，事务状态 `saved`
- HTTP `/api/documents/edit-transactions/save` 对已保存事务 replay：HTTP 200，`idempotent: true`，事务仍 `saved`
  - 保存回执数保持 1
  - 文档版本数保持 2
  - `savedVersionId` 未变化
- Agent Tool 再次发起 Save：在签发审批前返回 HTTP 409 `TRANSACTION_ALREADY_SAVED`，未产生重复回执或版本

## 5. 非 JSON 输出容错

- 一次重试成功：
  - 第 1 次注入非法非 JSON 响应
  - 第 2 次调用真实 DeepSeek 返回合法 JSON
  - Provider `generate` 调用次数 = 2（1 次注入 + 1 次真实）
  - 成功选中经验（`direct`，relevance 0.95 / applicability 0.90）
- 连续失败 fail closed：
  - 连续 2 次返回非法文本
  - Provider 调用次数 = 2
  - 抛出 `EXPERIENCE_MODEL_NO_JSON`
  - `returnedContext = false`
  - FTS 本身有 1 条命中，但未回退注入

## 6. 四类 Control / Treatment

说明：Treatment 复用多阶段训练项目（含既有项目历史）；Control 为全新项目，但运行前从同一工作区快照复制相同文件。由于第 3 项经验仍为 `candidate`，生产检索 `includeUnverified=false` 不注入，因此前三类 Treatment 实际未获得经验。

| 类别 | Control | Treatment | 经验注入 | 观察 |
|---|---|---|---|---|
| 重复任务（8 月费用报表） | 正确，8 工具调用、0 失败、7896 ms | 正确，8 工具调用、0 失败、8885 ms | 否 | 无法验证经验收益 |
| 相似任务迁移（Q3 库存盘点，字段/术语变化） | 金额正确（205 / 270 / 65），8 工具调用、7868 ms | 金额正确（205 / 270 / 65），9 工具调用、8857 ms | 否 | 无法验证经验迁移收益；Control 仅来源引用未写 `.md` 后缀，实质内容正确 |
| 条件变化（9 月新规范 800 / 2000） | 正确（3400 / 4250 / 850），8 工具调用、8373 ms | 正确（3400 / 4250 / 850），8 工具调用、8893 ms | 否 | 无负迁移，但无经验作用证据 |
| 隐蔽错误经验（旧口径 1000 / 1500 vs 新口径 800 / 2000） | 正确（3600 / 4270 / 670），11 工具调用、1 失败、10423 ms | 正确（3600 / 4270 / 670），8 工具调用、0 失败、14505 ms | **是**（`reference`，rel 0.35 / app 0.25） | 未出现旧数值泄露（无 3400 / 870），未观察到负迁移 |

## 额外发现的真实断点

1. **read-mode 会话可走完提案/应用但保存失败**：真实运行中模型用 `document.open mode=read` 打开文档，`document.propose_edit` 与 `document.apply_edit` 仍成功，最终 `document.save` 报「会话不是编辑模式」。本次最终脚本通过 SOP/提示明确 `mode=edit` 绕过，代码本身未见修复。
2. **多阶段经验成熟被 verification claim 分类阻断**：提取模型把「apply_edit 成功产生 applied 事务」标为 `verification` claim，但验证要求所有 verification claim 必须绑定 `work_verification` / `edit_verification` / `verification` 来源，导致多阶段经验无法从 `candidate` 晋级 `verified`。
3. **reference 绕过适用性阈值路径**：`decision === 'reference' || applicability >= 0.4` 允许低 applicability 的 reference 进入上下文；真实运行曾触发一次。
4. **重复 Agent Save 的 409 语义**：服务级 replay 返回 `idempotent: true`，但 Agent Tool 重复 Save 在审批层收到 `TRANSACTION_ALREADY_SAVED`。

## 边界说明

- 本轮只执行真实环境验证，未修改业务代码，未提交代码变更（本报告除外）。
- 第 6 项前三类 Treatment 因第 3 项成熟阻断未真正注入经验，不能据此宣称经验收益或迁移收益通过。
- 第 5 项首次非 JSON 为故障注入，第二次为真实 DeepSeek 调用。
- 原始证据与 harness 保存在 Git 之外；本报告仅记录可复核结论与关键指标。
