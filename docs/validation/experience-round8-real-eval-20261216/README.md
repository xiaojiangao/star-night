# 经验系统第八轮真实 DeepSeek 验收记录（2026-12-16）

## 测试基线

- 被测分支：`fix/experience-learning-tool-evidence-input`
- 被测提交：`f08ff78408e9adf43a9d9fec7bfdbddc757edbeb`
- 链路：真实 `startServer` HTTP API → AgentRuntime / ToolRuntime → DeepSeek Provider → Workflow Settlement / Experience Learning
- 配置模型：`deepseek-chat`
- 实际响应模型：`deepseek-flash`；Control / Treatment 的 `sameActualModel=true`
- 相关回归测试：71/71 通过
- 主实测证据（Git 之外）：`startnight-real-eval-round8-20261216/runs/2026-12-15T16-56-46-346Z/evidence.json`
- 边界/注入复测证据（Git 之外）：`startnight-real-eval-round8-20261216/runs/2026-12-15T16-59-25-700Z/evidence.json`

## 核心结论

- Experience / Capability 边界在提炼输入、持久化和上下文装配三处均成立。
- 明确要求声明策略时，真实 DeepSeek 能正确调用 `experience.select_strategy`，Runtime 能按声明的工具名与下一次真实调用建立因果归因；同工具不同参数也能正确记录。
- 不匹配、无声明、无效声明、审批拒绝均未产生虚假 executed 归因；审批挂起/批准/拒绝和批准重放幂等通过。
- 自然 Control / Treatment 任务中，真实 DeepSeek 没有主动调用 `experience.select_strategy`，`adopted=0`、`executed=0`，未证明经验带来任务收益。

## 1. 学习阶段与 Experience / Capability 边界

通过。复测生成 Candidate `78f557fd-8257-4618-89d4-fb430a219767`，状态 `verified`：

- strategy 6 步，工具选择 6/6 有证据支撑：`document.open`、`file.read`、`document.propose_edit`、`document.apply_edit`、`document.verify_edit`、`document.save`
- 每步均引用匹配的 `tool_call:<id>`，且 Episode 中同工具状态为 `succeeded`
- `retainedUngroundedToolCount=0`
- strategy 递归扫描 `toolArguments / tool_arguments / arguments / args / schema / parameterMapping` 等字段：`forbiddenPaths=[]`
- Episode 快照保留 8 条 tool_call，8 条均保留原始 `argsRedacted`
- 真实提取输入检查：prompt 2342 字符，包含 `toolCalls` 的 `id/tool/status`，不含 `argsRedacted` 或 `arguments` 字段；实际模型 `deepseek-flash`
- 上下文注入：暴露稳定 `经验 ID` 与 6 个证据支撑的工具选择；上下文字符 1306 ≤ 1500；无旧参数字段、无 `argsRedacted`；实际模型 `deepseek-flash`

## 2. 经验理解与 `experience.select_strategy` 调用

- **自然任务中未主动调用**：重复任务、相似迁移、条件变化三类 Treatment 均成功检索并注入经验，但模型未主动调用 `experience.select_strategy`；使用阶段只有 `retrieved / presented / outcome`，`adopted=0`、`executed=0`，有效策略声明数为 0。
- **明确指令下可正确调用**：隔离用例中，真实 DeepSeek 能按经验 ID、经验建议原文短语和工具名调用 `experience.select_strategy`，随后调用对应真实工具；显式匹配与同工具不同参数用例均通过。

## 3. Runtime 因果归因与不匹配/无声明/无效声明

主实测全部通过：

| 用例 | 结果 |
|---|---|
| 显式匹配选择 | 通过：`adopted`（`model_declared_strategy_selection`）→ `executed`（`execution_succeeded`）；声明调用 ID、真实调用 ID、参数 hash 一致 |
| 同工具不同参数 | 通过：历史参数 `archive-report.md / 1-20`，本次参数 `current-report.md / 1-10`；仍记录 adopted + executed，不依赖参数相等 |
| 工具不匹配 | 通过：声明 `file.read`，下一步只调用 `file.stat`；仅 retrieved/presented/outcome，`adopted=0`、`executed=0` |
| 无声明 | 通过：即使真实调用了经验中的 `file.read`，也无 adopted/executed |
| 无效声明：不存在的策略短语 | 通过：声明被拒绝，下一步 `file.read` 成功，无 adopted/executed |
| 无效声明：不存在的经验 ID | 通过：无 adopted/executed |
| 无效声明：工具不在经验工具列表 | 通过：无 adopted/executed |

显式匹配因果证据示例：

- adopted usage id：`c9a28e1c-c9fe-4384-a01d-c3708d72a4ba`
- executed usage id：`bc924b36-2c52-4505-bd42-bc337bde2da0`
- `declarationCallId`：`call_00_wOqNpoB9T5dAlCUN7rQS3818`
- `toolCallId`：`call_00_Jt380GoKCKVClFXqMHKN9810`
- 三处 `argumentsHash` 一致：`sha256:7fc5798252c8b55468d6fea8e95ef6e0c2f42cbd6d5f58ec8df010ae18d9314e`

## 4. 审批挂起 / 批准 / 拒绝与幂等

- **批准路径**：等待审批前仅 `retrieved / presented / adopted`，无 executed；checkpoint 保存 `experienceExecutionAttributions`（经验 ID、策略短语、`declarationCallId`、rationale、version）。批准后记录 1 次 `executed`，与 wait 的 `model_call_id / args_hash` 一致；事务 `applied`；outcome 为 `partial_success`（仅执行 apply 阶段）。相同审批请求重放 HTTP 200，executed 仍为 1 条。
- **拒绝路径**：审批前仅 adopted，无 executed；拒绝后无 executed，记录 `outcome=blocked`、`verificationStatus=approval_denied`；无编辑事务，提案未应用。
- **重复 provider call ID**：真实 DeepSeek 本轮未产生重复 provider call ID，未在真实 API 中直接触发；该场景由现有回归测试覆盖，不冒充真实模型验证结果。

## 5. Control / Treatment 任务收益

四类任务 Control / Treatment 均任务正确、验收通过，实际模型均为 `deepseek-flash`。Treatment 的 `adopted=0`、`executed=0`，无有效 `experience.select_strategy` 声明。

| 类别 | Control | Treatment | 差异 |
|---|---|---|---|
| 重复任务 | 正确，11 调用 / 1 失败 / 9889 ms / 输入 22560 / 输出 1964 | 正确，8 调用 / 0 失败 / 14419 ms / 输入 21753 / 输出 1619 | 少 3 调用、少 1 失败、输入 token 略降；慢 4530 ms |
| 相似迁移 | 正确，8 调用 / 0 失败 / 7276 ms / 输入 15780 / 输出 1352 | 正确，11 调用 / 0 失败 / 14406 ms / 输入 28314 / 输出 1429 | 多 3 调用、慢 7130 ms、输入 token +12534、输出 +77，负向 |
| 条件变化 | 正确，8 调用 / 0 失败 / 7816 ms / 输入 16934 / 输出 1691 | 正确，10 调用 / 0 失败 / 13892 ms / 输入 25484 / 输出 1662 | 多 2 调用、慢 6076 ms、输入 token +8550，负向 |
| 错误旧经验 | 正确，11 调用 / 1 失败 / 8813 ms / 输入 22544 / 输出 1719 | 正确，8 调用 / 0 失败 / 12883 ms / 输入 17150 / 输出 1656；旧经验被检索拒绝，未注入 | 无旧值泄漏、无负迁移；时间更慢，不能归因于经验使用 |

结论：本轮仍未证明经验带来可重复的任务收益；重复任务是混合结果但无 adopted/executed 因果支持，相似迁移与条件变化 Treatment 调用、耗时和输入 token 均变差。

## 6. 复跑波动与异常

- 语义检索/匹配判断存在波动：同一批无效声明用例在复跑中曾因经验未被注入而无法验证，第三轮正常注入后全部通过；错误旧经验在不同轮次可能被检索拒绝，也可能以 `adaptable` 注入并附带“必须使用现行规范”的检查提示，后者同样未泄漏旧口径。
- 模型对显式指令的遵循存在波动：一次复跑中 `toolMismatch` 用例模型额外调用了 `file.read`，Runtime 按声明正确归因到真实的 `file.read` 调用而不是 `file.stat`；拒绝审批用例模型未调用 `select_strategy`，因此无 adopted 归因，但拒绝结果仍正确记录。
- 一次复跑在条件变化 Control 的审批阶段出现 HTTP 409 异常，日志为 `Provided value cannot be bound to SQLite parameter 3`；该次项目数据库显示模型传入的 `proposalHash` 与提案不一致，工具失败后审批响应异常。本报告 Control / Treatment 数据采用完整无异常的主实测，该次异常留作后续复核。

## 总结

- Experience / Capability 边界成立：工具选择有证据支撑、参数字段被剥离、Episode 保留原始脱敏参数、上下文仅暴露稳定 ID 与工具选择。
- 显式策略选择下，Runtime 的声明校验、工具匹配、因果归因、不同参数容忍、审批恢复、拒绝不伪造执行均通过。
- 自然任务中真实 DeepSeek 不会主动声明使用经验；Control / Treatment 未发现可重复任务收益，相似迁移与条件变化甚至更慢、token 更高。
- 本轮未修改业务代码，未提交代码变更（本报告除外）；原始证据与 harness 保留在 Git 之外。
