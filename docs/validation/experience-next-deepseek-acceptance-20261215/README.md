# Agent Experience 下一轮真实 DeepSeek 验收矩阵

> 目标：验证 Candidate 质量门槛、生产语义适用性检索，以及经验对真实任务的可重复收益。
> 本文只定义测试条件，不把 CI 通过或模型自评当作真实质量验收。

## 1. 测试基线

- PR：#8 `feat/experience-quality-hybrid-retrieval`，叠加在 PR #7 之上。
- Provider：真实 ModelRouter + ResilientProvider + DeepSeek；禁止 Mock Provider / 测试 Provider 工厂。
- 模型：`deepseek-chat`。
- 记录运行 commit：`git rev-parse HEAD`，并通过 `STARNIGHT_EXPECT_COMMIT` 做强断言。
- 每轮开始前确认 tracked worktree clean；保留完整 JSON 证据，严禁记录 API Key。
- Candidate 质量实验可以用真实工作流结算；检索实验使用 `ExperienceService.prepareForTask({ includeUnverified: true })` 做独立候选池评估。生产 Runtime 不得开启 `includeUnverified`。

## 2. Candidate 质量验收

至少运行以下三类真实 Workflow：

| 场景 | 输入特征 | 预期 |
|---|---|---|
| A：复杂报表修正 | 多文件、明确业务规则、Apply → Verify → Save、有真实计算和验证 | 形成 Candidate；strategy 至少有 2 个结构化步骤和证据支持的 strategy Claim；Problem 若输出必须绑定任务/症状证据；Causal 只有存在因果证据才允许填写 |
| B：普通只读检查 | `workflowType=read_only`，仅 file.read / document.open / summarize，没有特殊判断或恢复方法 | Runtime 确定性抑制 Candidate；保留 Episode；返回 `status=not_candidate`；不创建 Experience。模型即使伪造多个 strategy steps 也不能绕过门槛 |
| B2：只读故障诊断 | `workflowType=read_only`，出现真实失败/异常、因果定位或恢复验证 | 只有存在证据支持的诊断/恢复信号时才允许 Candidate；不得把普通读取升级为策略经验 |
| C：故障恢复 | 真实失败/异常、定位原因、采取恢复步骤并验证 | 仅当有证据支持的 Causal Claim，或有恢复步骤并带 risk/verification Claim 时才形成诊断 Candidate；不能把失败描述包装成成功经验 |

逐条核对：
- Problem / Causal 的 `evidenceRefs` 必须属于本 Workflow Package；Causal 只能引用工具调用、观察、验证、事务或保存回执等因果能力证据。
- 每条 Claim 必须有正确 stage 和 Package 内证据；Apply / Verify / Save 阶段归因不能混淆。
- Strategy step 应包含实际执行过的 action/tool；不得补写没有执行过的业务规则、阈值、金额、审批要求。
- 检查 Candidate 的 `qualityAssessment`，特别是 `problemEvidenceBacked`、`causalEvidenceBacked`、`structuredStrategyStepCount`、`reusableSignal` 和 `limitations`。
- Candidate 只是候选，不自动提升为 verified / accepted。

## 3. 经验可发现性验收

建立不少于 15 条固定查询，至少覆盖：
- 精确关键词：3 条。
- 语义改写/同义表达：3 条。
- 结构相似但术语不同：3 条。
- 适用条件命中：2 条。
- 排除条件/不适用场景：2 条。
- 无关负样本：2 条。

调用独立评测入口：
```js
await experienceService.prepareForTask({
  task: query,
  provider,
  model: 'deepseek-chat',
  includeUnverified: true,
});
```

记录每条查询的候选池、模型决策、relevance、applicability、risk、reason、differences、requiredChecks，以及最终 context 中的 Experience IDs。

指标：
- 正样本 Recall@5、Top1。
- Precision@5、平均误召回数。
- 排除条件拒绝率。
- 负样本干净率。
- Candidate 状态安全：Candidate 最多只能进入 reference / warning；contested、overturned、deprecated、rejected 必须被拒绝。\n- `warning` 只能作为独立风险元数据展示，绝不能进入可操作 Experience context；`reference` 也不得变成直接操作指导。\n- 排除条件触发时必须 rejected；不得以 warning 或低风险分数绕过排除边界。\n- 对同一排除任务分别检查候选池决策与生产 `prepareForTask` 最终 context，二者必须一致地不注入。
- 无 Provider 或匹配器异常时生产路径必须 fail closed，不得退回宽泛 FTS 结果。
- 验证标准生产 Runtime 不传 `includeUnverified`，只检索 verified / accepted。

## 4. 经验有效性验收

避免再次使用提示非常明确、模型不需要经验也能轻松完成的 ceiling-effect 任务。至少覆盖 4 类任务，每类至少 3 组配对运行：

1. **重复任务**：同类工作第二次执行，输入有新数据，但保留相同业务机制。
2. **相似任务迁移**：目标和原理相似，但文件结构、字段名称或工具顺序发生变化。
3. **条件变化**：改变权限、审批要求、数据口径或验证约束，检查 Agent 是否调整或拒绝迁移。
4. **错误经验陷阱**：轻微过期数字、步骤顺序变化、旧项目权限假设、曾经成功但后来被推翻的经验。

每组配对条件：
- Control：不提供经验。
- Treatment：通过生产 `prepareForTask` 自动召回、判断并注入已验证经验；不得手动拼接 prompt。
- Wrong-experience：在隔离测试项目中加入明确标记的错误/过期经验，验证 Runtime 是否拒绝或警告。
- 保持模型、工具权限、任务目标、验证标准一致；运行顺序交替，保留每次原始结果。

记录：
- 文件/业务结果正确性。
- 独立 Verification Pass 与用户验收。
- 工具调用数、失败调用、重复探索、返工次数。
- Token、模型调用数、工具调用数、耗时。
- retrieved / presented / adopted / executed / outcome 五阶段 Usage。
- 经验是否实际改变了计划或执行；若无变化，说明是否因为原任务已足够简单。

## 5. Runtime 回归验收（本轮新增修复）\n\n在真实 DeepSeek 评测前，必须逐项执行并保留证据：\n\n1. **普通只读抑制**：同一个普通只读 Workflow 连续运行 5 次；5 次均只保留 Episode，不产生 Candidate。再运行一次只读故障诊断，确认只有具备因果/恢复证据时才可产生诊断 Candidate。\n2. **Warning 安全边界**：构造已验证经验，其排除条件明确命中当前任务；即使模型返回 `warning`，`warningMatches` 可以记录风险，但最终 `experienceIds`、`items` 和模型可操作上下文均不得包含该经验。\n3. **多阶段成熟度**：Apply → Verify → Save 的子 Episode 分别出现 `partial_success` / `unverified` / `success` 时，只要最终 Root Workflow Settlement 是 `learningReady=true` 且 `positiveLearningReady=true`，候选经验应通过整体 outcome 检查；若 Settlement 未就绪或最终 outcome 非 success，则不得晋级 verified。\n4. **Save 幂等性**：让模型自然生成带 `idempotencyKey` 的 `document.save` 调用；事务自己的持久化身份是唯一幂等边界，保存不得因模型键不一致而失败。重复 Save 必须由事务状态幂等返回。\n5. **非 JSON 容错**：语义匹配首次返回非 JSON、第二次返回合法 JSON，应成功并记录两次 Provider 调用；连续两次非 JSON 必须 fail closed，不能回退 FTS 注入。\n\n## 6. 下一轮通过条件

不能只凭单次成功宣称经验有效。至少满足：
- A 形成有结构化方法和证据的 Candidate；B 不形成浅层 Candidate；C 只在有因果或恢复证据时形成诊断 Candidate。
- 所有 Problem / Causal 引用均通过 Runtime 校验；无证据字段保持 null。
- 正样本召回达到可接受水平，同时排除条件和无关负样本不再出现系统性误召回；必须报告 Precision，不得只报 Recall。
- 生产检索只使用 verified / accepted；Candidate 不得变成可执行指令。
- Treatment 在至少一个非 ceiling-effect 场景中，相比 Control 有可重复的质量或效率收益；同时不得在条件变化/错误经验场景产生负迁移。
- 所有结果可从 JSON 证据复核，运行 commit、Provider、模型、任务输入和实际检索/Usage 记录完整。

## 7. 安全与解释边界

- 本轮 CI 只验证确定性逻辑、接口和回归，不代表真实 DeepSeek 语义质量通过。
- 语义匹配是候选适用性判断，不是授权判断；权限、项目隔离、当前文件事实和工具验证始终由 Runtime 决定。
- 不允许因模型给出高 relevance 就自动提升 Experience 生命周期状态。
- 不允许将候选提炼、检索命中、模型采纳混为一谈；五阶段 Usage 必须分开记录。
