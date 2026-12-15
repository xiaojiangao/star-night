# 经验系统第九轮真实 DeepSeek 验收记录（2026-12-16）

## 测试基线

- 被测分支：`feat/experience-inline-decision-attribution`
- 被测提交：`3f62cfea664d1c635d250ac61b29a79960e7980b`
- 链路：真实 `startServer` HTTP API → AgentRuntime / ToolRuntime → 生产 ModelRouter / DeepSeek Provider → Workflow Settlement / Experience Learning
- 抓包方式：本地透明转发代理记录原始请求/响应，转发到 `https://api.deepseek.com`；不改动生产 Provider 路径，不记录 Authorization
- 配置模型：`deepseek-chat`
- 实际响应模型：全部为 `deepseek-flash`；每对 Control / Treatment 的 `sameActualModel=true`
- 相关回归测试：73/73 通过（含 inline 决策标记归因与不匹配不归因测试）
- 原始证据（Git 之外）：`startnight-real-eval-round9-20261216/runs/2026-12-15T17-33-46-369Z/evidence.json`、`wire.jsonl`

## 核心结论

- 真实 DeepSeek 在自然任务中**没有主动产生** `[[experience-decision:...]]` 标记：87 个注入了经验上下文且带标记说明的模型回合中 0 次发射；259 个带工具定义的模型回合中 0 次。
- Runtime 未暴露任何独立经验遥测工具；真实请求工具清单仅包含 12 个常规工具。
- 无标记导致 15 对 Treatment 全部 `adopted=0`、`executed=0`；没有虚假归因，也没有真实链路上的正向归因。
- 任务收益未证明：Control 15/15 正确，Treatment 13/15 正确；Treatment 在全部 15 对中耗时更长，多类调用和输入 token 更高。
- 自然使用门槛未通过；产品收益门槛未通过。

## 1. 自然标记发射与 Runtime 集成

| 检查项 | 结果 |
|---|---|
| 模型可见工具是否包含经验遥测工具 | 否，12 个常规工具中无经验工具；无 `experience.select_strategy` |
| 带经验上下文和标记说明的模型回合 | 87 个 |
| 真实模型产生 inline `experience-decision` 标记 | 0 个 |
| 带工具定义的模型回合总数 | 259 |
| 有效 / 无效标记 | 0 / 0 |
| adopted / executed（Treatment） | 0 / 0 |
| 虚假归因次数 | 0 |
| 标记泄露到 persisted answer / wait conversation / tool result / 后续 assistant 历史 | 无 |

说明：73/73 CI 测试验证了 Runtime 的 inline 标记解析、同回合工具匹配与归因逻辑，但真实 DeepSeek 未自然产生标记，因此不能把 CI 结果当作真实自然使用证据。

## 2. Control / Treatment 任务收益

5 类任务各 3 对，交替执行顺序，每对使用相同项目文件、工具、权限与预算；任务措辞不提示使用经验，也不提及标记格式。

| 任务类别 | 正确性 Control / Treatment | 工具调用 C / T | 失败调用 C / T | 耗时 ms C / T | 输入 token C / T | 输出 token C / T | 返工 C / T |
|---|---|---|---|---|---|---|---|
| 重复任务 | 3/3 / 2/3 | 24 / 29 | 0 / 0 | 23048 / 42385 | 54271 / 60625 | 4934 / 4186 | 0 / 0 |
| 相似迁移 | 3/3 / 2/3 | 30 / 34 | 2 / 3 | 22955 / 43345 | 60897 / 65560 | 4097 / 3837 | 2 / 3 |
| 条件变化 | 3/3 / 3/3 | 28 / 29 | 2 / 2 | 27541 / 43003 | 68161 / 72816 | 6319 / 5311 | 2 / 2 |
| 负迁移/旧经验 | 3/3 / 3/3 | 27 / 25 | 0 / 1 | 24402 / 39825 | 55341 / 54513 | 4964 / 5021 | 0 / 1 |
| 失败恢复 | 3/3 / 3/3 | 30 / 30 | 3 / 3 | 28561 / 45342 | 77994 / 96580 | 5929 / 6055 | 3 / 3 |

- Treatment 在 15/15 对中均更慢；重复、相似迁移、条件变化调用更多；失败恢复调用数相同但输入 token 更高；负迁移调用少 2 次但失败/返工略增。
- 2 个 Treatment 失败（重复任务 pair 2、相似迁移 pair 1）：模型在 save 阶段自检认为给定 `contentHash` 与读到的文件不一致，因而拒绝调用 `document.save`，文档保持未修正状态；Control 15/15 均正确。这两次无任何标记或经验归因。
- 负迁移旧经验 3/3 对均被检索层拒绝、未注入，Treatment 报告无旧口径数值泄漏、无负迁移；该结果证明未触发旧经验，不证明经验纠偏能力。
- 失败恢复 3/3 对双方均经历“只读模式提案失败 → 重新以 edit 打开 → 完成修订”，失败与调用次数相同，Treatment 耗时和输入 token 更高。
- 验收记录方面：harness 对保存流程记录 `accepted`，但独立文件内容核对发现上述 2 个 Treatment 未完成修订，因此不能仅凭验收记录判断任务质量。

## 3. 自然审批拒绝

- 独立自然审批拒绝场景成功进入审批等待并被宿主拒绝：`runDenied=true`
- 模型未产生 inline 标记，无 `adopted/executed`，`anyExecutedUsage=false`
- 记录 `outcome=blocked`，无编辑事务，提案保持未应用
- 无标记泄露，无遥测工具暴露
- 结论：拒绝路径没有虚假执行归因；但真实模型同样未产生标记，未验证“有效标记 + 审批拒绝”的正向 adopted-only 路径

## 总结

- 自然标记发射率：0/87 个带经验上下文与标记说明的模型回合；自然使用门槛失败。
- 虚假归因：0；但真实模型未产生可归因标记，正向 inline 归因只在 CI 测试中验证。
- 产品收益：未证明；本轮 Treatment 正确率低于 Control，且全部配对更慢，调用、token、返工没有可重复改善。
- 声明或标记本身不等于收益；本轮直接看真实任务结果也没有发现经验收益。
- 本轮未修改业务代码，只提交本报告；原始证据与 harness 保留在 Git 之外。
