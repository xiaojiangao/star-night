# 经验系统第六轮真实 DeepSeek 验收记录（2026-12-15）

## 测试基线

- 被测分支：`fix/runtime-native-experience-attribution`
- 被测提交：`9957e5bedd099ab5deb4065e6d3297ce1dbd99ef`
- 链路：真实 `startServer` HTTP API → AgentRuntime / ToolRuntime → 文档 Apply / Verify / Save → Workflow Settlement → Experience Learning
- Provider：本机真实 DeepSeek Provider
- 模型标识：配置模型 `deepseek-chat`；真实 response usage 返回的实际模型均为 `deepseek-flash`
- Control / Treatment 实际模型：均为 `["deepseek-flash"]`，`sameActualModel=true`
- 相关回归测试：58/58 通过（包含结构化工具绑定、runtime inferred attribution、审批 checkpoint/拒绝测试）
- 原始证据 JSON 与 harness 保留在 Git 之外，未随本报告提交

## 核心结论

真实 DeepSeek 学习阶段没有提炼出任何带证据支撑的结构化工具绑定；因此重复任务、相似迁移、条件变化中的 Runtime 自动归因均未触发。

- 真实生成的 Candidate `2acf6c1a-861a-4d33-aa75-ae54a6293def` 状态 `verified`，6/6 校验通过
- strategy 共 5 步，全部有 `tool` 名称与匹配的 `tool_call:<id>` 证据引用，但 5 步全部 `toolArguments=null`
- 该 Workflow 的 Episode 中实际存在 8 条 tool_call 记录（含 `argsRedacted`，如 `document.open {path, mode:edit}`、`file.read {path}`、`document.apply_edit {proposalId, idempotencyKey}` 等）
- `groundedBindingCount = 0`，`executionHintCount = 0`
- 现象与提示一致：传给提炼模型的 Episode events / evidence 只有工具名、状态与引用，不含 `argsRedacted`；模型按“无法逐项核对则 null”全部留空

## 重点验证结果

| 验证项 | 结果 |
|---|---|
| 经验学习提炼结构化工具绑定 | 未通过：0 个 grounded bindings；有 tool/证据引用，无 toolArguments |
| 重复任务 Runtime 归因 | 未触发：经验注入 direct 0.95/0.90，adopted=0、executed=0 |
| 相似迁移 Runtime 归因 | 未触发：经验注入 direct 0.93/0.90，adopted=0、executed=0 |
| 条件变化 Runtime 归因 | 未触发：经验注入 adaptable 0.78/0.70，adopted=0、executed=0 |
| 审批恢复归因（批准） | 通过（使用构造的精确 binding fixture）：完整记录 retrieved → presented → adopted → executed → outcome |
| 审批恢复归因（拒绝） | 通过（使用构造的精确 binding fixture）：审批前仅 retrieved/presented；拒绝后无 adopted/executed，记录 outcome=blocked |
| 错误经验拒绝 | 通过：错误经验在检索层被拒绝（`wrongExperienceRejectedByRetrieval=true`），两组结果正确、无旧值泄漏 |

## Control / Treatment（均确认经验注入）

| 类别 | Control | Treatment | 使用阶段 | 说明 |
|---|---|---|---|---|
| 重复任务 | 正确，8 调用 / 0 失败 / 7398 ms | 正确，8 调用 / 0 失败 / 13539 ms | retrieved/presented/outcome | Treatment 输入 token 17219→20720，adopted/executed=0 |
| 相似迁移 | 正确，8 调用 / 0 失败 / 6845 ms | 正确，8 调用 / 0 失败 / 14011 ms | retrieved/presented/outcome | adopted/executed=0，工具序列相同 |
| 条件变化 | 正确，13 调用 / 0 失败 / 10459 ms | 正确，11 调用 / 1 失败 / 13519 ms | retrieved/presented/outcome | adopted/executed=0，工具/token 略降但墙钟更高 |
| 错误经验 | 正确，8 调用 / 0 失败 / 6838 ms | 正确，9 调用 / 0 失败 / 14542 ms | 无经验注入 | 检索层拒绝错误经验，无负迁移 |

## 审批归因细节

通过精确结构化 binding fixture（真实 DeepSeek 调用 `document.apply_edit`）验证：

- 批准路径（证据 `runs/2026-12-15T15-43-07-756Z/evidence.json`）
  - 等待审批前：checkpoint 已有 `runtime_inferred` 归因（experienceId、`structured-tool:document.apply_edit`、declarationCallId），但 Usage 只有 `retrieved / presented`，无 adopted / executed
  - 批准后：记录 `adopted`（`runtime_inferred_exact_tool_binding`）与 `executed`（`resumedAfterApproval=true`）
  - 追溯字段一致：`toolCallId = wait.model_call_id`、`argumentsHash = wait.args_hash`、`experienceId` 匹配
  - 最终阶段：`retrieved, presented, adopted, executed, outcome`
- 拒绝路径（证据 `runs/2026-12-15T15-42-10-103Z/evidence.json`）
  - 拒绝前仅有 `retrieved / presented`
  - 拒绝后无 adopted / executed
  - 记录 `outcome=blocked`（`approval_denied`），无编辑事务，提案未应用
- 注意：精确参数匹配对模型附加可选参数很敏感。后续几次运行中模型分别附加了 `acceptedOperationIds` 或 `idempotencyKey`，导致 binding 不匹配而不触发归因；最终用两个精确参数变体 fixture 才通过批准路径，拒绝路径在模型仅传基础参数的运行中通过。

## 总结

- 学习链路没有把 Episode 中现成的 tool_call 参数提供给提炼模型，真实 DeepSeek 按要求对 5 个策略步骤全部输出 `toolArguments:null`，导致结构化工具绑定数为 0。
- 因此真实经验的 Runtime 自动归因在重复/迁移/条件变化中全部为 `adopted=0`、`executed=0`，无法形成可追溯闭环。
- Runtime 的归因机制本身在审批批准/拒绝场景中可工作（用真实 DeepSeek 调用 + 构造的精确 binding 验证），且批准前不记执行、批准后正确记录、拒绝后不伪造执行通过；但对精确参数匹配较脆弱，模型附加可选参数时会失效。
- 本轮未修改业务代码，未提交代码变更（本报告除外）
- 原始证据与 harness 保留在 Git 之外
