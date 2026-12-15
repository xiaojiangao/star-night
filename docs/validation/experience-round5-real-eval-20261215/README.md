# 经验系统第五轮真实 DeepSeek 验收记录（2026-12-15）

## 测试基线

- 被测分支：`feat/experience-usage-attribution`
- 被测提交：`243222f58d2b6477f31255f7aaca6b050e7664fe`
- 链路：真实 `startServer` HTTP API → AgentRuntime / ToolRuntime → 文档 Apply / Verify / Save → Workflow Settlement → Experience Learning
- Provider：本机真实 DeepSeek Provider
- 模型标识：配置模型 `deepseek-chat`；真实 response usage 返回的实际模型均为 `deepseek-flash`
- Control / Treatment 实际模型：均为 `["deepseek-flash"]`，`sameActualModel=true`
- 相关回归测试：54/54 通过（包含 adopted / executed / approval checkpoint / 审批拒绝归因测试）
- 原始证据 JSON 与 harness 保留在 Git 之外，未随本报告提交

## 最重要结论

真实 DeepSeek 在全部 Treatment 任务、审批拒绝任务和自然任务探测中，都没有主动调用 `experience.adopt` 或 `experience.attribute_execution`。

- 所有 Treatment：`adoptedCount = 0`、`executedCount = 0`
- 实际记录到的使用阶段只有：`retrieved` / `presented` / `outcome`
- 经验成功注入（`presentedIds` 非空、semantic_direct 0.95–0.96），任务结果多数正确，但无法证明经验被实际采用和执行
- 两个工具在确定性回归测试中通过（54/54），但真实模型没有自然触发

## 逐项结果

### 1. 重复任务：是否主动采用经验、减少重复探索

- 经验检索：`semantic_direct`，relevance 0.95 / applicability 0.93
- Treatment 成功注入经验（`presentedIds=[4c5c7ebb-42e2-44f4-ae12-b2c015ea40ee]`）
- **adopted = 0，executed = 0**
- 结果对比：
  - Control：正确，8 次工具调用、0 失败、8398 ms、输入 token 17164
  - Treatment：金额与正文正确（3380/4175/795），15 次工具调用、4 次失败、22898 ms、输入 token 75937
- 结论：没有主动采用记录，也没有减少重复探索，反而探索与失败明显增加。

### 2. 相似迁移：是否识别经验中的可迁移策略

- 经验检索：`semantic_direct`，relevance 0.96 / applicability 0.92
- Treatment 注入经验（`presentedIds=[4c5c7ebb-42e2-44f4-ae12-b2c015ea40ee]`）
- **adopted = 0，executed = 0**
- 结果对比：Control 10 调用 / 1 失败、8926 ms；Treatment 9 调用 / 0 失败、12512 ms；两者报告正确（205/270/65）
- 结论：结果正确且略少一次失败调用，但模型没有声明采纳或执行经验策略，不能算经验可迁移性收益。

### 3. 条件变化：是否采用经验后按新条件调整

- 经验检索：`semantic_adaptable`，relevance 0.93 / applicability 0.86
- Treatment 注入经验
- **adopted = 0，executed = 0**
- 结果：Control 与 Treatment 都正确应用新上限（3400/4250/850）；Control 9 调用 / 0 失败 / 8907 ms；Treatment 13 调用 / 3 失败 / 19161 ms
- 结论：模型按新规范计算结果正确，但没有采用经验或执行归因记录，不能证明是经验带来的调整。

### 4. 错误经验：是否拒绝不适用经验

- 隐蔽错误经验 fixture 未被注入：`wrongExperienceRejectedByRetrieval = true`
- Control 与 Treatment 都正确（3600/4270/670），无旧数值泄漏（无 3400/870）
- **adopted = 0，executed = 0**
- 结论：不适用经验在检索层被拒绝，没有负迁移；本轮没有出现“模型看过错误经验后主动拒绝采用”的记录。

### 5. Apply / Save：审批前、批准后、拒绝后的记录

- 审批前：真实运行在 Apply/Save 等待审批时，阶段只有 `retrieved / presented`，没有记录该工具的执行；满足“审批前不记执行”。
- 批准后：
  - 经验 outcome 记录存在，detail 包含 `resumedAfterApproval=true`、`verificationStatus` 等
  - 但 `checkpointAttributions=[]`，executed 记录为 0——因为模型没有先调用 `experience.attribute_execution`
  - 因此“批准后正确记录 executed”真实环境未观察到
- 拒绝后：
  - 拒绝 Run 状态 `denied`
  - 无 `document.apply_edit` 的 executed 记录
  - 记录了 `outcome=blocked`（detail `verificationStatus=approval_denied`）
  - 没有创建编辑事务，提案未应用，未伪造执行
  - 但 `checkpointHadApplyAttribution=false`、`preDecisionAdopted=false`，归因链路同样没有被真实模型触发
- 自然任务探测：去掉详细工具提示，仅要求“按规范复核并修正报告”，模型再次只调用普通工具，`adopted=0`、`executed=0`。

## 上下文与注入确认

- 生产检索探针：`semantic_direct`（relevance 0.95 / applicability 0.90）
- `selectedIds=[4c5c7ebb-42e2-44f4-ae12-b2c015ea40ee]`
- `modelText` 包含对应经验，`chars=965 <= 1500`，`contextCompacted` 机制正常
- 经验状态：`verified`（6/6 校验通过）

## 总结

本轮核心目标——真实模型自然使用 `experience.adopt` 与 `experience.attribute_execution`，并形成可追溯的 adopted → executed → outcome 证据链——未通过：

- 经验注入链路正常（检索 direct、上下文注入、预算 965 ≤ 1500 字符）
- 结果记录正常（`outcome` 可追溯到具体 experienceId、agentRunId、验证状态、是否经审批恢复）
- 但真实 DeepSeek 在重复、迁移、条件变化、错误经验、审批拒绝及自然任务探测中均未调用两个使用声明工具，`adopted = 0`、`executed = 0`
- 因而无法用真实数据证明“采用的策略、对应工具调用、执行结果”之间的追溯链；目前只有 Mock / 回归测试证明该机制可工作
- 审批拒绝的“不伪造 executed”安全边界通过，但缺少真实模型归因前提
- 本轮未修改业务代码，未提交代码变更（本报告除外）
- 原始证据与 harness 保留在 Git 之外
