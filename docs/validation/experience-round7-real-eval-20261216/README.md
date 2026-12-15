# 经验系统第七轮真实 DeepSeek 验收记录（2026-12-16）

## 测试基线

- 被测分支：`fix/experience-learning-tool-evidence-input`
- 被测提交：`7c35d2cc38a25d806c21d168f1e8f416e418f873`
- 链路：真实 `startServer` HTTP API → AgentRuntime / ToolRuntime → 文档 Apply / Verify / Save → Workflow Settlement → Experience Learning
- Provider：本机真实 DeepSeek Provider
- 模型标识：配置模型 `deepseek-chat`；真实 response usage 返回的实际模型均为 `deepseek-flash`
- Control / Treatment 实际模型：均为 `["deepseek-flash"]`，`sameActualModel=true`
- 相关回归测试：66/66 通过
- 原始证据 JSON 与 harness 保留在 Git 之外，未随本报告提交

## 1. 学习阶段：是否真正生成 toolArguments 并通过证据校验

未通过。该分支已将 Episode 的 `toolCalls` 与完整 `argsRedacted` 传入提炼上下文，但真实 DeepSeek 输出：

- Candidate `dcf64060-848a-4464-a63c-f2c3a7a0cfba`，状态 `verified`
- strategy 共 5 步：
  - 第 1 步把 `document.open` + 3 次 `file.read` 合并为概括性步骤，`tool=null`
  - 其余 4 步有 `document.propose_edit / apply_edit / verify_edit / save` 工具名
  - 5 步全部 `toolArguments=null`
- `groundedBindingCount = 0`
- `stepsWithToolArguments = 0`
- Episode 中实际存在 8 条 tool_call 及完整 `argsRedacted` 可核对
- 生产注入时 `executionHintCount = 0`，`items[0].executionHints = []`

结论：证据输入问题已修复，但真实模型没有产出结构化工具参数绑定；有工具名和证据引用，无 `toolArguments`。

## 2. 经验调用阶段：重复 / 相似迁移 / 条件变化 Runtime 归因

均未触发。三类 Treatment 都成功检索并注入了经验，但 `adopted=0`、`executed=0`，只有 `retrieved / presented / outcome`：

| 类别 | 检索决策 | 经验注入 | adopted | executed |
|---|---|---|---|---|
| 重复任务 | `adaptable`，rel 0.92 / app 0.86 | 是 | 0 | 0 |
| 相似迁移 | `adaptable`，rel 0.82 / app 0.68 | 是 | 0 | 0 |
| 条件变化 | `adaptable`，rel 0.94 / app 0.86 | 是 | 0 | 0 |

原因链路：`toolArguments` 全为空 → 无 `executionHints` → 无精确结构化绑定可匹配 → 无自动归因。

## 3. 参数匹配：额外携带 idempotencyKey / acceptedOperationIds

未合理处理，存在简单漏记。真实 DeepSeek 专项测试：

- 经验 binding 参数：`["proposalId", "proposalHash"]`
- 真实模型调用参数：`["proposalId", "proposalHash", "idempotencyKey"]`
- 模型仅额外增加可选 `idempotencyKey`
- 结果：
  - 工具调用成功，事务已 `applied`
  - `adoptedCount = 0`、`executedCount = 0`
  - 仅记录 `retrieved / presented / outcome`
- 结论：当前 Runtime 使用完整参数对象精确相等比较，模型附加 `idempotencyKey` 或 `acceptedOperationIds` 时绑定直接失配，归因被漏记，未做可选参数容忍或规范化匹配。

## 4. 实际收益：是否减少重复探索、工具调用和失败

三类 Treatment 都注入经验、最终报告正确，但无 adopted/executed，且未显示稳定收益：

| 类别 | Control | Treatment | 差异 |
|---|---|---|---|
| 重复任务 | 正确，8 调用 / 0 失败 / 8316 ms / 输入 token 17210 | 正确，13 调用 / 1 失败 / 15937 ms / 输入 token 35908 | 多 5 调用、多 1 失败、更慢、token 明显增加 |
| 相似迁移 | 正确，10 调用 / 0 失败 / 7265 ms / 输入 token 20601 | 正确，8 调用 / 0 失败 / 12405 ms / 输入 token 21262 | 少 2 调用，但更慢、token 略增 |
| 条件变化 | 正确，9 调用 / 1 失败 / 7787 ms / 输入 token 20328 | 正确，11 调用 / 0 失败 / 15945 ms / 输入 token 26912 | 多 2 调用、少 1 失败、更慢、token 增加 |
| 错误经验（旧口径） | 正确，9 调用 / 0 失败 / 7830 ms | 正确，8 调用 / 0 失败 / 10368 ms | 错误经验被检索层拒绝，未注入，无旧值泄漏 / 无负迁移 |

结论：仅凭经验注入，未观察到可重复的探索减少、工具数下降或失败下降；重复与条件变化 Treatment 成本更高，相似迁移仅调用数少 2，但耗时和 token 未改善。

## 5. 审批恢复归因（补充验证）

本轮主运行中审批归因 fixture 测试通过（`approvePass=true`、`denyPass=true`）：

- 批准路径：等待审批前仅有 `retrieved / presented`；批准后记录 `adopted`（`runtime_inferred_exact_tool_binding`）、`executed`（`resumedAfterApproval=true`）、`outcome`，可追溯到 `toolCallId` / `argumentsHash`
- 拒绝路径：审批前无 adopted/executed；拒绝后无 adopted/executed，仅记录 `outcome=blocked`，无事务、提案未应用

## 总结

- 学习输入已包含 toolCall 参数证据，但真实模型仍未输出任何 `toolArguments`，结构化绑定数为 0。
- Runtime 自动归因在重复、相似迁移、条件变化中全部为 0；真实经验使用闭环仍未建立。
- 参数匹配对模型额外携带 `idempotencyKey` 等可选参数仍过于严格，真实测试中出现“工具成功执行但归因漏记”。
- 审批恢复机制本身在精确 binding fixture 下通过；但通用真实经验仍无法驱动它。
- 经验注入未带来可重复的实际收益。
- 本轮未修改业务代码，未提交代码变更（本报告除外）；原始证据与 harness 保留在 Git 之外。
