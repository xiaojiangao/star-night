# P2 Provider 接口契约 — 正式设计冻结评审

> 日期：2026-11-17
> 状态：**冻结评审进行中；P2 设计未冻结、未批准；不构成实现或验证授权。**
> 评审对象：`docs/P2_PROVIDER_CONTRACT_DESIGN.md` @ `25882e7`
> P1 基线：tag `provider-gate-p1-frozen` → `ceeed35` → 设计冻结提交 `c7d925b`
> 授权边界：仅评审；未授权 Mock/静态契约验证、实现、真实 Provider 接入或 P3～P6。

## 1. 评审范围

本轮只评审已落库的 P2 v2 设计草案，不扩展设计范围、不修改 P1、不写代码、不执行验证。

重点四项：

1. 契约完整性：Provider、Adapter、Kernel 职责是否存在遗漏或交叉。
2. 状态一致性：超时、取消、重试、恢复、重复 ToolCall 是否映射到明确状态。
3. 安全闭环：Locality、凭据、ToolResult 不可信数据、Schema Snapshot 是否有明确责任主体。
4. 与 P1/B2/B3/B4.4/C3.1 兼容性：是否存在第二套幂等、审批、Claim、文件写入或恢复机制。

## 2. 评审结论摘要

| 维度 | 结论 | 说明 |
|---|---|---|
| Provider / Kernel 权责 | 通过 | Provider 只提议；Kernel 掌握接收、授权、执行、验证 |
| ToolCall 身份与幂等 | 通过（有措辞问题） | Kernel 裁决正确；§9 GAP-02 措辞需修正 |
| Schema Snapshot | 通过 | Kernel 权威链完整，可追溯模型可见定义 |
| 三层能力模型 | 通过 | 值/证据分离，交集判定，未知安全失败 |
| Locality | 有条件通过 | 出口事实方向正确；连接层执行主体未明确 |
| 流式协议 | 不通过（阻断） | v1 非流式工具回合与 §7.3 `tool_call_end` 要求矛盾 |
| 重试与执行策略 | 有条件通过 | 参数明确；重试必须显式保留 request_id/turn_id |
| 错误码扩展 | 通过 | P2 增量，不修改 P1 |
| DeepSeek 证据 | 通过 | 字段完整，非敏感 |
| GAP 差异清单 | 通过（有措辞问题） | 证据属性完整；GAP-02 需修正 |
| 与 P1/B2/B3/B4.4/C3.1 兼容 | 设计层通过 | 未发现第二套机制；需正式兼容矩阵 |

**总体：架构方向通过；P2 设计冻结不批准。6 项阻断项解决后可进入冻结签字。**

## 3. 冻结前阻断项

### B-01 非流式 ToolCall 完整性规则自相矛盾

- 位置：§7.1、§7.3。
- 问题：§7.1 明确 v1 工具回合非流式；§7.3 却无条件要求 `tool_call_end` 已出现。非流式 `generateToolTurn` 不产生流式事件，按当前文本无法完成交付判定。
- 必须明确两条路径：
  - 非流式：完整 `ProviderResponse` + `finish_reason=tool_use` + 全部 ToolCall 完整 + Kernel Schema 校验；不要求 `tool_call_end`。
  - 流式（未来）：`tool_call_end` + 协议终止事件 + 完整校验。
- 状态：未解决。

### B-02 finish_reason 与 toolCalls 的一致性矩阵缺失

- 位置：§3.3、§5.2、§5.3、§7.3、§8。
- 问题：未定义哪些 `finish_reason` 允许携带 ToolCall，以及异常组合如何处理。不同实现可能把 `max_tokens`、`refusal`、`timeout`、`canceled`、`error` 与部分 ToolCall 混在一起。
- 必须在冻结前给出矩阵，至少覆盖：
  - `tool_use`：允许 ToolCall，且应为非空；空集合视为协议错误。
  - `end`：不得携带 ToolCall；携带即协议错误。
  - `max_tokens`：不得交付完整 ToolCall；部分调用 → `TOOL_CALL_INCOMPLETE`；文本 partial 允许。
  - `refusal`：不得携带 ToolCall；携带即协议错误。
  - `timeout` / `canceled` / `error`：不得携带 ToolCall；映射到 `PROVIDER_TIMEOUT` / `PROVIDER_CANCELED` / 明确错误对象。
  - 未知 `finish_reason`：`PROVIDER_PROTOCOL_ERROR`。
  - Ollama `done_reason` 到上述值的映射必须明确；未知值不得默认 `end`。
- 状态：未解决。

### B-03 Provider 重试未显式绑定原 request_id / turn_id

- 位置：§3.2、§8.2、§8.3。
- 问题：文档禁止重试生成新 ToolCall ID，但未明确 Provider 请求重试必须复用同一 `request_id` 与 `turn_id`。若重试被当作新 turn，可能绕过原回合身份约束。
- 必须明确：
  - 模型通信重试复用原 `request_id` 与 `turn_id`；
  - 只有新的逻辑模型回合才生成新 `turn_id`；
  - 重试不得产生新 ToolCall 身份；
  - 模糊结果失败关闭，不通过新身份重试。
- 状态：未解决。

### B-04 ProviderResponse.error 与 StreamEvent 负载结构未定义

- 位置：§3.3、§7.2。
- 问题：`ProviderResponse.error` 只有字段名，没有结构；`StreamEvent` 只有事件名，没有负载定义。v1 支持文本流式，至少需要 delta、usage、终止原因与错误的统一结构，否则各实现会分叉。
- 需要在冻结前定义：
  - `error` 最小结构：`code`、`message`、`retryable`、可选 `provider_status`/`details`；不得含凭据或未脱敏内容。
  - `StreamEvent` 最小负载：事件类型、delta/usage/finish_reason/error 的适用字段。
  - 终止事件与错误事件的互斥/优先级。
- 状态：未解决。

### B-05 Locality 连接层执行主体未明确

- 位置：§2.1、§6.2。
- 问题：设计正确要求连接时校验实际远端地址、防 DNS rebinding、禁止重定向逃逸，但没有指定由哪个组件执行（ProviderTransport、Endpoint Resolver、网络层或 Kernel 代理），也没有说明 ModelRouter 与 Kernel 如何验证该事实。
- 必须明确责任主体与证据：
  - 谁在连接时校验实际远端地址；
  - 谁解析并拒绝非 loopback 解析结果；
  - 谁禁止/校验重定向；
  - 谁在连接目标变化时重新验证；
  - 谁记录可审计的出口证据。
- 不得把“Provider 配置为 local”当作连接层已执行。
- 状态：未解决。

### B-06 §9 GAP-02 措辞重新引入 Adapter hash 权威

- 位置：§3.5、§9 GAP-02。
- 问题：GAP-02 写“同 hash 幂等候选；不同 hash 冲突”，但 §3.5 已确定 Adapter 只能按 `name + arguments` 报告候选，`payload_hash` 由 Kernel 计算和裁决。该措辞会造成 Adapter 拥有 hash 权威的误解。
- 必须改为：
  - 同 `name + arguments`：同一身份候选；
  - 不同 `name + arguments`：冲突候选；
  - Kernel 根据 `payload_hash` 与唯一约束裁决。
- 状态：未解决。

## 4. 需澄清项（非阻断，但建议冻结时定稿）

| ID | 事项 | 建议 |
|---|---|---|
| C-01 | `deadline` 写“绝对或相对” | 选定一种；建议绝对 epoch ms + 剩余预算，避免两种实现 |
| C-02 | `parameters` / `usage` 无字段结构 | 定义最小字段集，避免 Provider 分叉 |
| C-03 | `base64url` 变体/填充未指定 | 指定 RFC 4648 §5 base64url、无填充、UTF-8 输入 |
| C-04 | Schema Snapshot 内容摘要算法未指定 | 使用 canonical JSON + SHA-256；与 `sha256-jcs-v1` 对齐 |
| C-05 | Circuit Breaker 阈值/冷却未定义 | 可作为实现配置，但不得改变 locality/retry 语义 |
| C-06 | 持久化位置表述不一致（Run/Wait vs Run/Wait/Checkpoint） | 统一为 Run/Wait/Checkpoint |
| C-07 | DeepSeek `parameter_profile_hash` 算法未定义 | 指定 canonical JSON + SHA-256 或等价非敏感摘要 |
| C-08 | P2-C 验证方案缺少新阻断项对应用例 | 增加 finish_reason 矩阵、非流式完整性、重试保留 turn_id 用例 |

## 5. 与 P1 / B2 / B3 / B4.4 / C3.1 兼容性

| 既有契约 | P2 处理 | 结论 |
|---|---|---|
| P1 Provider/Kernel 分离 | §2：Provider 只提议，Kernel 接收/授权/执行/验证 | 兼容 |
| P1 ToolCall 身份与 payload_hash | §3.5：Kernel 独占身份裁决与 hash | 兼容；B-06 措辞需修正 |
| P1 Wait/Approval/Resume/Claim | P2 禁止 Provider 创建/消费 Approval 或 Claim | 无第二套机制 |
| P1 B3 Handler | P2 禁止 Provider 调用 Handler 或写文件 | 兼容 |
| P1 B4.4 启动恢复 | P2 恢复复用持久化 RouteDecision/Capability Snapshot | 无第二套恢复状态机；B-03 需补强 |
| P1 C3.1 文件事务 | P2 不接触文件写入/替换/备份 | 兼容 |
| P1 ResultVerifier | P2 不授予 Provider 成功判定权 | 兼容 |
| P1 Locality 单调性 | P2 增加连接层出口校验 | 设计层兼容；B-05 责任主体待定 |
| P1 SecretStore / DPAPI | P2 只禁止凭据进入模型/日志/结果 | 兼容；实现仍归 P6 |
| P1 错误码 | P2 增加四个错误码，不修改 P1 | 兼容 |
| P1 v1 流式范围 | P2 v1 不要求流式 ToolCall | 兼容；B-01 需修正矛盾 |
| P1 测试矩阵/风险登记 | P2 不改动 | 兼容 |

未发现第二套幂等、审批、Claim、文件写入或恢复机制；设计层兼容结论为通过，但以 B-01～B-06 解决为前提。

## 6. 拟冻结边界（待阻断项解决后）

若评审批准，P2 冻结范围仅限：

- Provider 接口与共享执行策略；
- ToolCall 身份归一化与 Kernel 裁决边界；
- 三层能力声明与 Run Capability Snapshot；
- Ollama / OpenAI-compatible 适配边界；
- Locality Endpoint 与恢复语义；
- v1 流式范围与 ToolCall 完整性；
- 错误映射与重试参数；
- Schema Snapshot 权威链；
- GAP-01～14 差异清单（作为 P6 输入）。

不包含：

- 运行级契约验证；
- Mock/静态验证执行；
- Provider/Adapter/ModelRouter 实现；
- 真实 Provider 接入、凭据或网络；
- P3～P6。

P2 冻结只冻结接口契约与设计决策，不表示任何能力已通过运行测试。

## 7. 冻结退出条件

| # | 条件 | 状态 |
|---|---|---|
| 1 | B-01 非流式/流式完整性规则拆分 | 未解决 |
| 2 | B-02 finish_reason/toolCalls 矩阵 | 未解决 |
| 3 | B-03 重试保留 request_id/turn_id | 未解决 |
| 4 | B-04 error/StreamEvent 结构 | 未解决 |
| 5 | B-05 Locality 连接层责任主体 | 未解决 |
| 6 | B-06 GAP-02 措辞修正 | 未解决 |
| 7 | C 项澄清定稿 | 待处理 |
| 8 | 兼容性矩阵确认 | 设计层通过 |
| 9 | P2 评审签字 | 待签字 |

当前：**0/6 阻断项已解决；P2 设计冻结未批准。**

## 8. 评审签字（待填写）

| 项 | 内容 |
|---|---|
| 冻结决策 | ☐ 批准 P2 设计冻结　☐ 有条件批准　☐ 不批准 |
| 评审人 | |
| 日期 | |
| 条件/保留意见 | |
| 是否授权 Mock/静态验证 | ☐ 否（默认） |
| 是否授权 P2 实现 | ☐ 否（默认） |

未签字前：

- P2 状态保持“设计草案、冻结评审中”；
- 不得宣布 P2 设计冻结；
- 不得启动 Mock/静态契约验证；
- 不得启动 P2 实现或真实 Provider 接入。

## 9. 结论

**P2 v2 架构方向通过，契约主体可保留；但存在 6 项冻结前阻断项，当前不批准 P2 设计冻结。阻断项解决并完成签字后，方可宣布 P2 设计冻结。**
