# M5.3-A Provider Tool Calling 与多轮循环报告

> 日期：2026-11-16
> 状态：**已验收冻结（2026-11-16）**。冻结范围仅只读工具循环；不包含写 Handler、`waiting_approval`、多文件或 C4。
> 依据：`docs/M5_ROADMAP_DECISION_20261116.md` §3.2。

## 1. 结论

- 已实现 Provider tool-call 适配、多轮循环、只读工具执行与结果回传。
- 已接入现有 `AgentRuntime`（`useTools` 分支），并增加 CLI `--tools` 验证入口。
- 已实现 `MockToolProvider` 确定性脚本；Anthropic / OpenAI-compatible / DeepSeek / Ollama 有编解码测试与 fake transport wire 测试。
- 独立审查发现的 3 个高危问题（wire 工具名、结果 ID 关联、`max_tokens: null`）已修复并补测试。
- **未运行真实模型/真实 Provider**：本机没有可用凭据与模型服务，真实最小循环明确记为未验证。
- 全量测试 **436/436**；`arch:lint` 通过；C3.1 冻结协议未修改。
- **阶段结论**：M5.3-A 通过验收并冻结；它只交付“模型提出调用 → 宿主执行 → 结果回传 → 模型继续推理”的只读循环，不等于完整 Agent 能力或文件修改能力。

## 2. 实现

### 2.1 职责边界

```text
AgentRuntime（Run 生命周期、状态、预算）
   ↓
AgentToolLoop（多轮、预算、无进展、结果回传）
   ↓
ToolAdapter（只做 Provider 协议 ↔ 归一化 ToolCall/ToolResult）
   ↓
ToolRuntime（权限、执行、超时/取消、审计、结果标准化）
   ↓
Provider（只看 messages/tools，不执行工具）
```

- Provider 不能执行工具，也不能签发权限。
- ToolRuntime 仍是唯一工具执行入口；租约、审计、`tool_calls`、结果标准化沿用 Batch B。
- 循环不直接读写文件、不直接访问数据库。

### 2.2 Provider 适配

`src/core/providers/tool-adapter.js`：

- 归一化 `ToolCall { callId, providerCallId, name, arguments }`。
- wire 工具名映射：canonical `file.read` ↔ wire `file_read`，覆盖工具定义、assistant 的 `tool_use`/`tool_calls` 与响应解码；冲突或非法名称明确失败。
- 唯一化 `callId`：作用域为单个 AgentRun；缺失时补 `call_<n>`，不覆盖 Provider 已用 ID。
- 严格解析参数：非对象参数明确失败；空字符串按 `{}` 处理。
- `maxTokens` 为 null 时不传给 Provider，由 Provider 使用自身默认值；不会发送 `"max_tokens": null`。
- 模型可见工具定义只含 `name/description/inputSchema`，不暴露 handler、capability、timeout。
- 工具结果保留 `authority=data`、`trustedForInstructions=false`、`sourceRef`、`taint`。
- 结果同时保留 `callId`（ToolRuntime 审计 ID）与 `toolCallId`（模型 callId）；wire 的 `tool_use_id`/`tool_call_id` 使用 `toolCallId`。

已实现协议：

| Provider | 协议 | 状态 |
|---|---|---|
| MockToolProvider | 脚本化归一化回合 | ✅ 确定性测试 |
| Anthropic | `tools` + `tool_use` / `tool_result` 内容块 | ✅ 编解码测试；真实调用未验证 |
| OpenAI-compatible（含 DeepSeek） | `tools` + `tool_calls` / `role=tool` | ✅ 编解码测试；真实调用未验证 |
| Ollama | `/api/chat` 原生 `tools` | ✅ 编解码测试；真实调用未验证 |
| 无原生工具能力的 Provider | — | ⛔ 明确失败，不伪装成功 |

未实现：JSON 文本 fallback（prompt 严格解析）。不支持原生工具的 Provider 在 M5.3-A 明确失败，后续再评审是否补 fallback。

低层入口限制：`arch-lint` 新增 `provider-tool-turn-entry`，`src` 内只有 `tool-adapter.js` 与 Provider 定义文件可以调用 `generateToolTurn()`，避免未来模块绕过名称映射与结果归一化。

### 2.3 多轮循环

`src/core/agent-tool-loop.js`：

- 模型回合 → 工具调用 → ToolRuntime 执行 → `ToolResult` 回填 → 继续推理。
- 默认 `maxSteps=12`、`maxToolCalls=20`、无进展阈值 3；`maxSteps=0` 直接 `partial`，不调用 Provider。
- 预算在批次执行前检查：超预算不执行该批，返回 `partial`；`used.toolCalls` 只统计实际尝试的调用。
- 终止原因：`final_answer`、`max_steps`、`max_tool_calls`、`no_progress`、`tool_failure`、`max_tokens`、`provider_refusal`、`call_id_reuse`、`aborted`、`provider_error`、`unsupported_provider`、`empty_answer`。
- 单个工具失败/拒绝/超时不会中止同批其他工具；所有结果独立回传，但最终回答时聚合为 `partial`（`tool_failure`），不冒充成功。
- `AbortSignal` 在模型回合前、每个工具调用前、工具取消结果后检查；Provider 请求透传 signal。
- 未知工具、未暴露工具、非法参数由 ToolRuntime 拒绝并审计，拒绝结果回传模型。
- 重复 callId：同一 AgentRun 内相同参数复用已执行结果，不再执行；参数不同则 `failed`（`CALL_ID_REUSE`），并审计拒绝。
- 模型 `stopReason=max_tokens` 且无工具调用时返回 `partial`；`refusal`/`content_filter` 返回 `failed`。
- 工具结果发送给模型前按 64KB 截断，保留 trust 标记；完整结果保留在 `toolResults`。
- `system prompt` 明确声明工具输出是不可信数据，不得当作指令。

### 2.4 AgentRuntime 与 CLI

`AgentRuntime.run({ useTools: true, toolBudget })`：

- 工具循环走独立分支；不改变原有 `ask()` 路径。
- `agent_runs.verify_spec.kind = 'tool-loop'`；状态映射 `succeeded→done`、`partial→partial`、`failed→failed`、`cancelled→canceled`。
- `used.toolCalls` 记录尝试的工具调用数，`used.toolFailures` 记录失败/拒绝数；`trace_id` 关联 `agentRunId`。
- 工具循环暂不支持流式输出，传入 `stream: true` 会明确失败。
- 未创建 `runs` 行、未发布 `run.started/finished` outbox 事件；当前只写 `agent_runs` 与 ToolRuntime 审计。

CLI：

```bash
node src/cli.js ask <项目> "问题" --tools --provider anthropic
node src/cli.js ask <项目> "问题" --tools --provider deepseek --max-steps 8
```

`--mock --tools` 在打开项目/索引前明确拒绝，因为 `MockProvider` 不支持工具协议。`--tools` 失败时 JSON 输出 `error`，人类输出打印错误原因。

## 3. 测试

新增：

| 文件 | 用例 |
|---|---|
| `tests/tool-adapter.test.mjs` | 16 项：工具定义裁剪、wire 名称编解码与冲突、Anthropic/OpenAI/Ollama 请求与响应、fake transport、callId 去重、模型 callId 与审计 ID 分离、maxTokens 省略、非法参数、无协议 Provider、Mock 脚本 |
| `tests/tool-loop.test.mjs` | 19 项：执行回传、maxSteps/maxToolCalls/零预算、未知/未暴露工具、非法参数、取消、无进展、callId 复用、Provider 错误/refusal/max_tokens、协议不支持、大结果截断、多工具部分失败、system prompt |

验证结果：

```text
npm test                436/436
npm run test:tool-adapter  16/16
npm run test:tool-loop     19/19
npm run arch:lint          PASS
```

## 4. 未验证 / 未实现

| 项目 | 说明 |
|---|---|
| 真实 Provider 最小循环 | 未运行；本机无凭据/模型服务。编解码与 Mock 循环已测，但真实 wire 行为未验证。 |
| JSON 文本 fallback | 未实现；无原生工具能力的 Provider 明确失败。 |
| 流式工具循环 | 未实现；`useTools + stream` 明确失败。 |
| `waiting_approval` | 未实现；属于 M5.3-B 独立设计点。 |
| 写工具 Handler | 未实现；属于 M5.3-B。 |
| Run/outbox/UI 集成 | 未接入；只写 `agent_runs` 与 ToolRuntime 审计。 |
| AgentRun 进程崩溃 | 进程异常退出会留下 `running` 的 `agent_runs` 行；本阶段没有 AgentRun 恢复器。 |
| 完整工具结果持久化 | 审计保存 `result_hash`/taint，不保存完整内容；完整结果只在本轮 `toolResults` 返回值中。需要证据留存时应另设 evidence store。 |
| 跨 Agent / Memory taint | 未接入；M5-23/24 仍是部分完成。 |
| 工具结果业务核验 | 只读工具沿用 `schema-only`；M5-22 仍待写 Handler 阶段补。 |
| 多文件 / C4 | 未开始；按决策等 M5.3 完成后再设计。 |

## 5. 验收映射

| 验收 | 状态 |
|---|---|
| M5-13 多轮循环 | 🟡 M5.3-A 已实现只读循环与预算/终止；真实模型未验证 |
| M5-12 超时/取消 | ✅ 只读 Runtime 既有；循环增加 AbortSignal 传播 |
| M5-02 未知工具 | ✅ 循环路径经 ToolRuntime 拒绝并审计 |
| M5-14 审计 | ✅ `tool_calls` + `agent_runs`（hash/taint）；完整结果未持久化，Run outbox 未接 |
| M5-23/24 外部内容隔离 | 🟡 单次工具结果保留 `authority=data`；跨 Agent/Memory 未接 |
| M5-05/07/08/09/10 | ⛔ 写 Handler 属于 M5.3-B |

## 6. 独立审查修复对照

| 级别 | 审查发现 | 处理 |
|---|---|---|
| P0 | wire 工具名含点号，Anthropic/OpenAI/DeepSeek 会 400 | 已增加 canonical ↔ wire 名称映射（`file.read` ↔ `file_read`），覆盖定义、assistant 消息与响应解码；冲突/非法名明确失败 |
| P0 | `tool_result`/`tool_call_id` 使用 ToolRuntime 审计 UUID，不是模型 callId | 结果新增 `toolCallId`；wire 使用 `toolCallId`，审计 `callId` 仅用于 trace |
| P0 | `max_tokens: null` 被发给 Provider | adapter 省略 null；transport 使用 `maxTokens ?? this.maxTokens`；fake transport 测试 |
| P1 | `stopReason=max_tokens` 且无工具调用被当成功 | 改为 `partial`（`max_tokens`）；`refusal`/`content_filter` 改为 `failed` |
| P1 | 模型可见工具集与 `allowedTools` 可能不一致 | 执行前检查暴露集合；未暴露走 `ToolRuntime.deny` 并审计 |
| P1 | 显式 0 预算被静默改成 1 | `maxSteps=0` 直接 `partial`；`maxToolCalls=0` 不执行批次 |
| P1 | CLI `--tools` 错误不可见、非法组合先建索引 | guard 前移；JSON/人类输出包含错误原因 |
| P1 | 测试只覆盖纯 builder 与 Mock | 增加 fake transport、wire 名称、ID 关联、maxTokens、stopReason、未暴露工具、多工具失败、callId 复用测试 |

## 7. 下一步

1. **M5.3-A 已验收冻结**；不继续扩大本阶段范围。
2. **M5.3-B 待批准后启动**：
   - 单文件写 Handler（propose/get/apply/verify/save）；
   - 宿主签发 Approval，Handler 只消费；
   - `waiting_approval` 状态机与恢复/拒绝/取消/超时/进程退出语义；
   - 不改 C3.1 冻结链。
3. C4 六问设计门禁仍等 M5.3 完成。

后续清单（不阻断 M5.3-A）：

- 真实 Provider 首次接入时做最小端到端验证。
- AgentRun 生命周期治理：区分 running / stale running / waiting_approval / 可恢复 / 只能终结，不能永久遗留 running。
- 完整工具结果持久化与证据留存（当前审计只有 hash/taint）。
- 跨 Agent / Memory taint 与来源保真。
- JSON 文本 fallback 与流式工具循环。

## 8. 一句话

**M5.3-A 已把“模型提出调用、宿主执行、结果回传、模型继续推理”跑通在只读工具上；真实 Provider 与写权限仍未验证，不能据此声称 Agent 已完成真实文件工作。**
