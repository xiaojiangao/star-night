# P2 Provider 接口契约与能力声明 — 设计修订稿 v2

> 日期：2026-11-17
> 状态：**P2 v2 设计草案；十项决定 + 六项补充 + 五项落库前细节已落实；文档/架构检查通过；运行级契约验证未执行；未冻结、未授权实现。**
> 唯一设计基线：P1 tag `provider-gate-p1-frozen` → `ceeed35` → 设计冻结提交 `c7d925b`
> 检查基线：`d0cd9b8`（代码与 `c7d925b` 一致，差异仅为文档提交）
> 变更控制：不修改 P1 冻结内容；与 P1 冲突以 P1 为准，变更走新版本或独立提案。
> 授权边界：只读 P1 与现有 Kernel 契约；只写设计；不执行 Mock/静态验证；不连接 Ollama/DeepSeek；不使用凭据；不发网络请求。

## 0. 本轮修订摘要

| 评审意见 | 处理 |
|---|---|
| 本地 callId 生成 | 采纳 `local:<turn_id>:<rawIndex>`，增加 `provider:` 命名空间 |
| payload_hash 归属 | 唯一由 Kernel 计算，Provider/Adapter 不得提交可被信任的 hash |
| 四个新增错误码 | 全部采纳，纳入 P2 增量契约 |
| v1 流式 ToolCall | 不要求；文本可流式，工具回合非流式 |
| 能力声明数据模型 | 值/证据分离，三层交集判定，不做覆盖关系 |
| Ollama 能力探测 | v1 不主动探测，采用显式模型能力清单 |
| OpenAI-compatible 多 choice | 一律拒绝，只接受一个有效 choice |
| 重试策略 | 3 次尝试、2 次重试、累计等待 20 秒、Retry-After 上限 10 秒 |
| DeepSeek 版本证据 | 增加独立、非敏感、可追溯证据结构 |
| generateToolTurn 限流 | 必须进入统一 Provider Execution Policy |
| 六项契约补充 | Schema Snapshot、Adapter 无幂等权、取消信号、Locality Endpoint、能力持久化、差异证据状态 |

评审结论保持：**方向通过，主体保留，暂不冻结。**

### 0.1 落库前五项技术细节

| 细节 | 落点 |
|---|---|
| Locality 必须落实到实际网络连接与出口事实 | §6.2 |
| Provider 原生 call_id 编码可逆、确定性、无碰撞 | §3.5 |
| Schema Snapshot 足以复现当时模型可见工具定义 | §2.3 |
| 重试预算服从总 deadline，超时不通过新身份绕过幂等 | §8.2 |
| 恢复使用持久化 Capability Snapshot 与 RouteDecision | §4.3、§6.3 |

## 1. 目标与边界

P2 的目标是得到一份可独立评审、没有隐含执行权限、能直接指导 P3/P6 实现的 Provider 契约：

1. Provider 接口契约与能力声明；
2. Ollama、OpenAI-compatible 适配边界；
3. ModelRouter 与 `locality_policy` 接线契约；
4. 流式响应、ToolCall 完整性与错误映射；
5. 不支持能力的显式处理。

P2 不实现 Provider/Adapter/ModelRouter，不执行测试，不建立 fixture，不做 UI、发布门禁或 P6。本文代码路径引用只用于说明现状差异，不构成实现授权。

## 2. 架构边界与权限

### 2.1 分层

```text
AgentRuntime / Kernel
  → ModelRouter（路由、locality、能力检查）
  → ProviderTransport（模型通信、响应解析）
  → ToolAdapter（协议归一、候选 ToolCall 标准化）
  → Kernel ToolCall 接收/幂等
  → B2 Claim / B3 Handler / C3.1 / ResultVerifier
```

- Provider 只负责模型通信、响应解析、ToolCall 提议标准化。
- ToolAdapter 只做协议归一，不执行工具、不授权、不做数据库幂等读回。
- ToolCall 接收记录、`payload_hash`、Claim、Handler、Receipt、ResultVerifier 全部归 Kernel。
- 模型输出和 ToolResult 都是数据，不是指令。

### 2.2 Provider 禁止项

Provider/Transport 不得：

- 派发 ToolCall 或调用 ToolRuntime/Handler；
- 创建或消费 Approval；
- 建立或修改 Execution Claim；
- 读写项目数据库、写文件；
- 判定执行成功或生成 Version/Receipt；
- 读取 Approval Token、项目数据或未授权凭据；
- 绕过 ModelRouter 直接创建；
- 自行切换 Provider 或放宽 locality；
- 自行计算并提交一个被 Kernel 信任的 `payload_hash`。

### 2.3 Schema 权威链

Kernel 是 Schema 与参数校验的唯一权威：

```text
Kernel 创建 Model Turn
  → 生成模型可见 Tool Definition（name/description/inputSchema）
  → 保存内部 Tool Schema Snapshot（tool → schemaVersion/inputSchema/toolVersion/内容摘要）
  → Provider 只收到模型可见定义
  → Adapter 返回 wire tool name + arguments
  → Kernel 根据本回合 Snapshot 解析规范工具名与 Schema Version
  → Kernel 权威校验参数
  → Kernel 计算 payload_hash
```

- 模型、Provider、Adapter 都不接收内部 Handler、审批策略、超时策略或 Schema Version。
- Adapter 不得猜测 Schema Version；Kernel 不在 Snapshot 中找到工具时拒绝为未暴露/未知工具。
- Schema Snapshot 与 Run/turn 关联并可追溯，不包含凭据或用户文件内容。

Snapshot 必须足以复现当时提供给模型的工具定义：

- 保存模型可见定义的原文：`name`、`description`、`inputSchema`；
- 保存定义内容摘要（如 canonical JSON hash）与 `snapshot_id`；
- 保存 `tool_schema_version` 与 `tool_version`；
- 保存生成时间与 Run/turn 关联；
- 历史 ToolCall 的接受/拒绝必须能通过该 Snapshot 解释；
- 不得保存 Handler、审批策略、凭据或用户文件内容。

### 2.4 取消信号

- `cancellation_signal` 是进程内运行时对象，只存在于 ProviderRequest。
- 不持久化 `AbortSignal`。
- Run 的取消事实由 Kernel 持久化；进程恢复后由 Kernel 重建新的运行时取消信号。
- Provider 不拥有取消 Run、Claim 或 Handler 的权限。

## 3. Provider 接口契约

### 3.1 方法与统一执行策略

Provider 只实现：

```text
generate(request) -> ProviderResponse
generateStream(request) -> AsyncIterable<StreamEvent>
generateToolTurn(request) -> ProviderResponse
```

三个方法都必须经过统一的 Shared Provider Execution Policy：

```text
Provider Interface
  ├─ generate
  ├─ generateStream
  └─ generateToolTurn
          ↓
Shared Provider Execution Policy
  ├─ Rate Limiting
  ├─ Retry Budget
  ├─ Circuit Breaker
  ├─ Deadline
  ├─ Cancellation
  └─ Error Normalization
```

不得出现普通文本请求经过 Resilience、工具回合绕过的情况。方法级重试差异见 §8.3。

### 3.2 ProviderRequest

与 P1 §4.1 一致：

```text
request_id          Kernel 生成，幂等关联用
run_id              Kernel Run
turn_id             Kernel 为本次模型回合生成
model               最终模型标识
messages            归一化对话
tools               模型可见工具定义
parameters          温度、最大输出等
deadline            绝对或相对截止时间
cancellation_signal 运行时 AbortSignal，不持久化
locality_policy     local-only | cloud-allowed
```

补充：

- `turn_id` 由 Kernel 生成并持久化；Provider 不得生成或改写。
- `tools` 只含 `name`、`description`、`inputSchema`；内部 `schemaVersion`、Handler、权限、超时、审批策略不得发给模型。
- `locality_policy` 是持久化策略快照，Provider 不得重新读取全局配置。
- 凭据只经 Provider 配置/SecretStore 注入，不进入 messages、tools、日志或 ToolResult。

### 3.3 ProviderResponse

与 P1 §4.2 一致：

```text
request_id
finish_reason   end | tool_use | max_tokens | refusal | timeout | canceled | error
content
tool_calls
usage
provider_metadata
error
```

- `finish_reason` 必须存在且属于已知枚举；未知值按 `PROVIDER_PROTOCOL_ERROR` 失败。
- `tool_calls` 只是候选提议，不是执行事实。
- `content` 中的“成功/已完成”不得作为执行成功依据。
- `provider_metadata` 不得含凭据、Approval Token、完整 Prompt 或未脱敏文件内容。

### 3.4 RawToolCall 与 ModelTurn

```text
RawToolCall {
  provider_call_id?    Provider 原生 id，可缺失
  name                 Wire 工具名
  arguments            未知类型，需 JSON 对象校验
}

ModelTurn {
  text
  toolCalls: [{
    callId            规范化模型调用 id
    providerCallId    原生 id 或 null
    name              规范工具名
    arguments         已解析 JSON 对象
    rawIndex          本回合原始顺序
  }]
  finishReason
  usage
}
```

### 3.5 ToolCall 身份与归属

P1 身份为 `(run_id, turn_id, call_id)`；`payload_hash` 由 Kernel 计算并持久化。

#### callId 规则

1. `turn_id` 由 Kernel 生成，同一次 `generateToolTurn` 调用内稳定。
2. Provider 原生 id 非空且有效 UTF-8 时：

```text
callId = "provider:" + base64url(UTF-8(native_call_id))
```

- 编码必须可逆、确定性、无损；同一原生 id 永远得到同一编码。
- 不做 `trim`、大小写折叠、Unicode 归一化、字符替换或截断。
- 编码必须能区分任意两个不同原生 id，不得因长度截断产生碰撞。
- 原生 id 无效 Unicode 或结构异常：`PROVIDER_PROTOCOL_ERROR`，不得当作“缺失”处理。

3. 仅当 Provider 未提供原生 id 或其为空白时：

```text
callId = "local:" + turn_id + ":" + rawIndex
```

4. `provider:` 与 `local:` 命名空间不同，避免原生/本地 id 碰撞。
5. 原生 id 重复：
   - 归一化后 `name + arguments` 相同：同一身份候选；
   - `name + arguments` 不同：身份冲突候选，Adapter 必须报告，不得重命名。
6. Adapter 只做身份归一化与重复候选报告，不访问数据库、不做幂等读回。
7. Kernel 在持久化接收事务中按 P1 唯一约束与 `payload_hash` 决定幂等读回或 `TOOL_CALL_IDENTITY_CONFLICT`。
8. 重复 id、不同参数，绝不能通过生成新 id 规避冲突。

#### payload_hash 归属

Kernel 独占以下链路：

```text
Kernel 解析参数
  → 从本回合 Schema Snapshot 获取 tool_schema_version
  → Kernel 权威 Schema 校验
  → Kernel 计算 sha256-jcs-v1
  → Kernel 持久化 identity + payload_hash
```

- Provider 和 Adapter 不得自行计算并提交一个被 Kernel 信任的 `payload_hash`。
- Provider/Adapter 若携带 hash，Kernel 忽略且不得用于唯一性判断。
- P1 的算法、字段、历史兼容规则保持原样。

## 4. 能力声明契约

### 4.1 能力值与证据分离

```text
Capability {
  value: supported | unsupported | unknown
  evidence: declared | probed | verified
  source: string
  version: string
  observed_at: ISO-8601
  conflict?: boolean
  error?: { code, message }
}
```

- `value` 描述能力本身；`evidence` 描述证据来源，不得混用。
- `declared`、`probed`、`verified` 不等于 `supported`。
- 冲突用 `value=unknown + conflict=true`；探测失败用 `value=unknown + error`。
- 未知、冲突、探测失败在请求级一律不可用。

### 4.2 三层交集判定

```text
C_request = C_provider ∩ C_model ∩ C_request_conditions
```

规则：

1. Provider 静态能力限定协议上限。
2. 模型能力进一步限定具体模型是否支持。
3. 请求级结合 locality、预算、协议、模型证据与本次请求条件。
4. 任意一层明确 `unsupported`，最终 `unsupported`。
5. 任意一层 `unknown`、冲突或探测失败，最终不可用。
6. 下层不得覆盖上层限制；不采用配置覆盖关系。

### 4.3 数据分层

| 数据 | 位置 | 内容 |
|---|---|---|
| Provider Profile | 本地配置 | 静态能力清单、协议、locality、认证方式；不进入项目数据 |
| 能力声明版本与摘要 | 本地配置/审计 | 版本、摘要，用于追溯 |
| Run Capability Snapshot | Run/Wait 持久化 | 本次请求采用的能力值、证据引用、声明版本/摘要 |
| RouteDecision | Run/Wait/Checkpoint 持久化 | 路由与 locality 决策，按 P1 要求 |

Run Capability Snapshot 与 RouteDecision 不得复制凭据、Endpoint 密钥或未脱敏配置。

### 4.3.1 恢复语义

- 恢复必须使用持久化的 Run Capability Snapshot 与 RouteDecision。
- 不得根据当前 Provider Profile 重新推断历史能力或历史路由。
- Profile 后续变更不得追溯改变既有 Run 的能力判定、Provider、Model 或 Locality。
- Capability Snapshot 或 RouteDecision 缺失、损坏、版本不兼容：安全失败，不重新推断。
- 恢复后的 Provider 调用仍受原 `locality_policy` 与 RouteDecision 约束。

### 4.4 声明结构（草案）

```json
{
  "schema_version": "p2-capability-2",
  "provider": {
    "id": "ollama",
    "protocol_version": "ollama-chat",
    "locality": "local",
    "auth": "none",
    "static": {
      "tool_calling": {
        "value": "supported",
        "evidence": "declared",
        "source": "provider-profile",
        "version": "1",
        "observed_at": "2026-11-17T00:00:00Z"
      },
      "streaming_text": {
        "value": "supported",
        "evidence": "declared",
        "source": "provider-profile",
        "version": "1",
        "observed_at": "2026-11-17T00:00:00Z"
      },
      "streaming_tool_calls": {
        "value": "unsupported",
        "evidence": "declared",
        "source": "provider-profile",
        "version": "1",
        "observed_at": "2026-11-17T00:00:00Z"
      }
    }
  },
  "model": {
    "id": "qwen3:30b-a3b",
    "version_evidence": {
      "requested": "qwen3:30b-a3b",
      "reported": null,
      "source": "declared",
      "fixed": false
    },
    "capabilities": {
      "tool_calling": {
        "value": "unknown",
        "evidence": "declared",
        "source": "model-profile",
        "version": "1",
        "observed_at": "2026-11-17T00:00:00Z",
        "conflict": true
      }
    }
  },
  "request": {
    "tool_calling": {
      "value": "unknown",
      "evidence": "declared",
      "source": "run-snapshot",
      "version": "1",
      "observed_at": "2026-11-17T00:00:00Z"
    }
  }
}
```

示例中模型只有声明、没有足够证据，因此 `value=unknown`、`conflict=true`，请求级不可用；正式实现只能使用 §4.1 的 `value` 枚举。

### 4.5 Provider 差异

| Provider | 静态能力 | 模型能力 | v1 处理 |
|---|---|---|---|
| Ollama | 协议支持 tools | 依赖模型/版本；tags 不证明 tool calling | v1 不主动探测；显式模型能力清单；未知按不支持 |
| OpenAI-compatible | 协议支持 tools | 依赖模型/版本/服务端方言 | 必须声明模型能力；未知按不支持 |
| DeepSeek | 经 OpenAI-compatible | 依赖模型版本 | 独立声明与版本证据；不复制专用 Provider 核心 |
| Anthropic | 现有实现 | 不在 v1 P2 范围 | 保持接口可扩展，不纳入 P2 交付 |

### 4.6 Ollama 能力探测

- v1 不主动探测；P2 只定义未来探测接口的扩展位置。
- `ollama` 名称和 `/api/tags` 都不是 tool calling 证据。
- 显式模型能力清单是唯一声明来源；没有明确证据时 `value=unknown`，请求级不可用。
- 未来探测必须单独定义探测内容、网络范围、证据强度和授权边界。

## 5. 适配边界

### 5.1 通用规则

- Wire 工具名只允许 `[a-zA-Z0-9_-]{1,64}`；规范名与 wire 名双向映射。
- 映射冲突返回 `TOOL_NAME_COLLISION`，不得任选其一。
- 未知 wire 名不得猜测；由 Kernel/ToolRuntime 按未暴露/未知工具拒绝。
- `arguments` 必须是 JSON 对象；字符串需解析；失败返回 `TOOL_CALL_ARGUMENTS`。
- ToolResult 回传保持 `authority=data`、`trustedForInstructions=false`。
- Adapter 不读项目数据库、不写文件、不签发/消费 Approval、不做幂等读回。

### 5.2 Ollama

| 项 | 契约 |
|---|---|
| Endpoint | `/api/chat` |
| ToolCall 形态 | `message.tool_calls[]`，参数通常为对象 |
| call_id | 可能缺失；使用 `local:<turn_id>:<rawIndex>` |
| 终止 | `done_reason`；有 tool_calls 时 `tool_use` |
| 流式 | v1 工具回合非流式；文本流式不携带可执行 ToolCall |
| locality | 仅受支持 loopback 视为 local；非 loopback 按 cloud 处理 |
| 能力 | 显式模型清单；不因 Ollama 名称或 tags 推定支持 |

### 5.3 OpenAI-compatible

| 项 | 契约 |
|---|---|
| Endpoint | `/chat/completions` |
| ToolCall 形态 | `choices[0].message.tool_calls[]`，`function.arguments` 为 JSON 字符串 |
| call_id | `tool_calls[].id`；重复按 §3.5 处理 |
| 终止 | `finish_reason`：`tool_calls`/`stop`/`length`/`content_filter` |
| 请求 choice | 设置 `n=1` |
| 响应 choice | 恰好一个有效 choice；零个、多个或结构异常均为 `PROVIDER_PROTOCOL_ERROR` |
| 流式 | v1 工具回合非流式；未来流式 ToolCall 必须满足 §7 |
| DeepSeek | 复用该边界；模型/版本/错误映射独立声明 |

不得默认取 `choices[0]`。多个 choice 会让 Kernel 无法确定哪个结果代表本次 ToolCall 提议。

### 5.4 适配差异清单

| 差异 | Ollama | OpenAI-compatible | 契约处理 |
|---|---|---|---|
| 工具名格式 | 通常允许点号 | 仅 `[a-zA-Z0-9_-]` | Wire 映射 |
| arguments | 对象 | JSON 字符串 | 统一解析为对象 |
| call id | 可能缺失 | 通常有 id | `provider:` / `local:` 命名空间 |
| 流式 tool calls | v1 不支持 | 协议可分片 | v1 不要求；未来按 §7 |
| 错误结构 | `error` 字段/HTTP | HTTP + `error` | 统一映射 |
| 模型能力 | 依赖模型 | 依赖服务端/模型 | 三层能力声明 |

## 6. ModelRouter 与 locality 接线契约

### 6.1 RouteDecision

```text
RouteDecision {
  route_id
  task
  profile_id
  provider
  model
  locality             local | cloud
  locality_policy      local-only | cloud-allowed
  locality_policy_version
  sensitivity          L1 | L2 | L3
  capability_snapshot  Run Capability Snapshot 引用/摘要
  reason
}
```

### 6.2 Locality Endpoint 判定

locality 是**网络出口事实**，不是 Provider 配置标签。不得仅凭 Provider 名称或 URL 字符串认定 local：

- 不得因为 Provider 名为 `ollama` 就认为 local。
- 不得因为 BaseURL 含 `localhost` 就无条件认定安全。
- v1 local Endpoint 仅接受受支持的 loopback：IPv4 `127.0.0.0/8`、IPv6 `::1`、`localhost` 且解析结果为 loopback。
- `0.0.0.0`/`::` 是 bind 地址，不是 client Endpoint，不得作为 local 证据。
- `localhost` 的解析结果必须**全部**位于允许的 loopback 范围；任一非 loopback 地址即拒绝。
- 连接时必须校验实际远端地址，不能只校验预解析结果；解析在连接时变化即拒绝，防止 DNS rebinding。
- 重定向默认禁止；不得跟随重定向逃逸到非 loopback；即使是 loopback 重定向也必须重新验证。
- 连接目标发生变化时必须重新验证，不能沿用旧的 local 判定。
- Endpoint Profile 变更必须重新路由并重新校验。
- 不满足本地 Endpoint 条件时直接拒绝，不自动转云端。

### 6.3 策略与恢复

- 所有 Provider 创建必须经 ModelRouter；禁止调用方直接 `createProvider`。
- `local-only` 只能选 local；任何 cloud 选择返回 `LOCAL_ONLY`。
- `cloud-allowed` 只允许用户明确选择的 cloud Provider；不得静默切换。
- L3 只允许 local；L2 选择 cloud 需要确认；未知 sensitivity 拒绝。
- `locality_policy` 缺失、损坏、版本未知：`LOCALITY_POLICY_MISSING`，安全失败，不默认 `cloud-allowed`。
- `RouteDecision` 与 Run Capability Snapshot 持久化到 Run/Wait/Checkpoint；恢复时复用，不重新路由。
- 恢复不得根据当前 Provider Profile 重新推断历史能力或历史路由；Profile 变更不追溯改变既有 Run。
- RouteDecision/Capability Snapshot 缺失、损坏、版本不兼容：安全失败，不重新推断。
- Provider 重试、备用 Provider、遥测、缓存、诊断继承同一策略；不得放宽。
- 能力检查在 Provider 调用前完成；请求级不可用直接拒绝，不发网络请求。
- ownership/fencing 校验仍在路由前执行。

## 7. 流式与 ToolCall 完整性

### 7.1 v1 能力范围

| 能力 | v1 |
|---|---|
| `generate` 文本生成 | 支持 |
| `generateStream` 文本流式 | 支持 |
| `generateToolTurn` 非流式工具回合 | 支持 |
| 流式 ToolCall | 不要求 |

- 首版不承担流式分片重组、半截响应恢复和重复事件处理。
- 若未来某 Provider 声明 `streaming_tool_calls=supported`，必须单独满足完整性契约，不能仅凭 SSE 能力认定支持。

### 7.2 事件

```text
start
delta
tool_call_start
tool_call_delta
tool_call_end
end
error
```

### 7.3 交付规则

ToolCall 只有同时满足以下条件才可形成可交付提议：

1. 收到协议规定的终止证据；
2. `tool_call_end` 已出现；
3. 身份、名称完整；
4. 参数 JSON 可解析且为对象；
5. 参数通过 Kernel Schema Snapshot 校验；
6. 同一回合内 call id 无冲突。

任何一项不满足：不得进入派发链路。

- JSON 可解析 ≠ 流式消息完整。
- 截断、缺终止证据、身份冲突、参数不完整：`TOOL_CALL_INCOMPLETE` 或对应显式错误。
- 用户取消 → `PROVIDER_CANCELED`；deadline 超时 → `PROVIDER_TIMEOUT`；不得混用。
- 文本流式结束也必须能判定终止原因；未知 `finish_reason` → `PROVIDER_PROTOCOL_ERROR`。

## 8. 错误映射与重试

### 8.1 错误码

P1 已有错误码保持有效。P2 采纳以下增量：

| 错误码 | 使用条件 | 可重试 |
|---|---|---|
| `PROVIDER_PROTOCOL_ERROR` | 未知 finish_reason、响应结构错误、多 choice | 否 |
| `TOOL_CALL_INCOMPLETE` | 流式截断、缺少终止证据、参数不完整 | 否 |
| `PROVIDER_BAD_REQUEST` | Provider 明确返回请求参数错误 | 否 |
| `LOCALITY_POLICY_MISSING` | 策略缺失、损坏、版本未知 | 否 |

- `PROVIDER_BAD_REQUEST` 只表示 Provider 返回的请求级错误。
- Kernel 本地 Schema 校验失败仍然是 `TOOL_CALL_ARGUMENTS`/ToolRuntime 校验错误，不得映射成 `PROVIDER_BAD_REQUEST`。
- 四个错误码是 P2 增量契约，不修改 P1 冻结文本。

### 8.2 重试参数

| 项 | 值 |
|---|---|
| 最大尝试次数 | 3 次（含首次请求） |
| 最大重试次数 | 2 次 |
| 累计重试等待预算 | 20 秒 |
| 普通退避 | 500ms、1s，带随机抖动 |
| `Retry-After` | 尊重服务端要求 |
| 单次 `Retry-After` 上限 | 10 秒 |
| 请求总 deadline | 硬边界，不得超过 Run 剩余预算 |

- 总请求 deadline 是硬边界；20 秒是累计重试等待预算，不得覆盖、延长或重定义总 deadline。
- 重试等待与单次请求执行时间共同受总 deadline 约束；剩余预算不足时停止重试。
- 服务端要求等待超过 10 秒，或等待后将超过剩余 deadline：停止重试并返回相应错误。
- 不得把 60 秒 `Retry-After` 截短为 10 秒后提前重试。
- 重试条件：
  - 429：有界重试；
  - 可重试的瞬时 5xx：有界重试；
  - 认证错误、参数错误：不重试；
  - 已向上层交付流式事件：禁止透明重试；
  - 已接收并持久化 ToolCall：不能通过 Provider 重试重新派发。
- 若 Provider 已接收请求、但 Kernel 尚未收到完整响应：
  - 不得生成新 ToolCall ID 绕过原回合身份约束；
  - 无法安全确定结果时失败关闭；
  - 模型通信截止失败用 `PROVIDER_TIMEOUT`；已进入 ToolCall 组装但缺终止证据/参数不完整用 `TOOL_CALL_INCOMPLETE`；
  - 若已存在 ToolCall 接收记录，按 P1 幂等/恢复处理，不重新派发。

### 8.3 方法级重试

| 方法 | 行为 |
|---|---|
| `generate` | 遵守普通模型请求重试规则 |
| `generateStream` | 已交付事件后不得透明重放 |
| `generateToolTurn` | 只重试模型通信；不得导致重复 ToolCall 接收/派发；模糊结果失败关闭 |

三个方法共享 Rate Limiting、Retry Budget、Circuit Breaker、Deadline、Cancellation、Error Normalization。

## 9. 现状差异与证据状态

检查基线：`d0cd9b8`（代码与 `c7d925b` 一致，差异仅为文档提交）。

| ID | 现状 | 目标契约 | 证据位置 | 状态 | 归属 |
|---|---|---|---|---|---|
| GAP-01 | 未知 finish_reason 默认 `end` | `PROVIDER_PROTOCOL_ERROR` | `src/core/providers/tool-adapter.js#normalizeStopReason` | 已确认（代码阅读） | P6 |
| GAP-02 | 重复 callId 生成新 id | 同 hash 幂等候选；不同 hash 冲突，不重命名 | `src/core/providers/tool-adapter.js#normalizeProviderTurn` | 已确认（代码阅读） | P6 |
| GAP-03 | 无原生 id 时生成 `call_N` 序列 | `local:<turn_id>:<rawIndex>` | `src/core/providers/tool-adapter.js#createToolAdapter` | 已确认（代码阅读） | P6 |
| GAP-04 | Adapter 不计算 payload_hash | Kernel 独占 `sha256-jcs-v1` | `src/core/providers/tool-adapter.js`、`src/core/agent-tool-loop.js` | 已确认（代码阅读） | P6 |
| GAP-05 | 超时可能映射为 `PROVIDER_UNREACHABLE` | `PROVIDER_TIMEOUT` 与 `PROVIDER_CANCELED` 分离 | `src/core/providers/http.js#requestJson` | 待核实（运行时错误名） | P6 |
| GAP-06 | 工具回合未统一经过 Resilience | 三方法共享执行策略 | `src/core/provider-limiter.js#ResilientProvider` | 已确认；调用路径待核实 | P6 |
| GAP-07 | 无 Retry-After/总等待预算 | §8.2 参数 | `src/core/provider-limiter.js#_run` | 已确认（代码阅读） | P6 |
| GAP-08 | 无三层能力声明 | §4 能力模型 | `src/core/providers/tool-adapter.js#createToolAdapter` | 已确认（代码阅读） | P6 |
| GAP-09 | locality 由 Provider 名/BaseURL 推导，策略版本未持久化 | §6 Endpoint 判定与 RouteDecision 持久化 | `src/core/model-router.js#route` | 已确认（代码阅读） | P6 |
| GAP-10 | 流式不处理 tool_calls 分片 | v1 不要求；未来按 §7 | `src/core/provider.js#generateStream`、`src/core/providers/openai.js#generateStream` | 已确认（代码阅读） | P6 |
| GAP-11 | 多 choice 默认取 `choices[0]` | 零/多/异常 choice 均协议错误 | `src/core/providers/tool-adapter.js#parseOpenAIToolTurn` | 已确认（代码阅读） | P6 |
| GAP-12 | 本地主密钥文件而非 DPAPI | P1 §9.1 DPAPI CurrentUser | `src/core/provider-config.js#_loadMasterKey` | 已确认（代码阅读） | P6 |
| GAP-13 | Tool Schema Version 未进入 Adapter 可见元数据 | Kernel Schema Snapshot 权威解析 | `src/core/providers/tool-adapter.js#toolDefinitionsForModel` | 已确认（代码阅读） | P6 |
| GAP-14 | 无 Schema Snapshot 权威链 | §2.3 | `src/core/agent-tool-loop.js#runToolLoop` | 已确认（代码阅读） | P6 |

- “已确认”仅表示代码阅读证据，不等于运行验收。
- “待核实”必须在 P6 前补齐运行/符号级证据。
- 本表不把任何差异视为已验收缺陷，也不构成 P6 授权。

## 10. 契约级验证方案（只设计，不执行）

| ID | 验证点 | 预期 |
|---|---|---|
| P2-C-01 | Provider 方法只含 generate/generateStream/generateToolTurn | 无执行/审批方法 |
| P2-C-02 | ProviderRequest 缺 turn_id/locality_policy | 明确拒绝 |
| P2-C-03 | 未知 finish_reason | `PROVIDER_PROTOCOL_ERROR` |
| P2-C-04 | arguments 非 JSON 对象 | `TOOL_CALL_ARGUMENTS`，不是 `PROVIDER_BAD_REQUEST` |
| P2-C-05 | 工具名映射冲突 | `TOOL_NAME_COLLISION` |
| P2-C-06 | 重复原生 id 同 payload | Adapter 报告候选，Kernel 幂等读回 |
| P2-C-07 | 重复原生 id 不同 payload | Kernel `TOOL_CALL_IDENTITY_CONFLICT`；Adapter 不重命名 |
| P2-C-08 | 无原生 id | `local:<turn_id>:<rawIndex>`；与 `provider:` 不碰撞 |
| P2-C-09 | v1 流式 ToolCall | 不要求；声明 unsupported 时明确拒绝 |
| P2-C-10 | 未来流式 ToolCall 截断/完整 | 截断不交付；完整且 Schema 通过才交付 |
| P2-C-11 | 用户取消 vs deadline | `PROVIDER_CANCELED` vs `PROVIDER_TIMEOUT` |
| P2-C-12 | 429/5xx | 3 次尝试、20 秒等待预算；不重派 ToolCall |
| P2-C-13 | local-only + 非 loopback Endpoint | 拒绝，零网络调用 |
| P2-C-14 | 策略缺失/损坏/未知版本 | `LOCALITY_POLICY_MISSING`，安全失败 |
| P2-C-15 | 恢复时复用 RouteDecision/Capability Snapshot | 不重新路由、不放宽 |
| P2-C-16 | Provider 静态支持、模型未知 | 请求级不可用 |
| P2-C-17 | 能力冲突/探测失败 | 按不可用处理 |
| P2-C-18 | Provider 返回“成功”文本 | 不作为执行成功 |
| P2-C-19 | ToolResult 含注入指令 | 仍为 authority=data |
| P2-C-20 | 日志/错误/诊断 | 无凭据、Token、未脱敏内容 |
| P2-C-21 | Schema Snapshot 解析工具与版本 | Adapter 不猜测；Kernel 权威校验 |
| P2-C-22 | Adapter 尝试幂等读回 | 不允许；只有 Kernel 可做 |
| P2-C-23 | 取消信号持久化 | 不持久化；恢复重建 |
| P2-C-24 | 能力声明持久化 | Profile 本地；Snapshot/RouteDecision 在 Run；不含密钥 |
| P2-C-25 | 三方法共享执行策略 | 均受限流/重试/熔断/截止/取消 |
| P2-C-26 | DeepSeek 版本证据 | 字段完整、可追溯、非敏感 |

执行上述验证需单独授权；P2 设计阶段只冻结方案与预期。

## 11. 评审决定与修订对照

### 11.1 十项决定（已落实）

| # | 事项 | 决定 |
|---|---|---|
| 1 | 本地 callId | 采纳 `local:<turn_id>:<rawIndex>`；原生 id 用 `provider:` 命名空间，确定性编码，不截断/清洗 |
| 2 | payload_hash 归属 | 唯一由 Kernel 计算；Provider/Adapter 提交的 hash 不被信任 |
| 3 | 四个新增错误码 | 全部采纳；`PROVIDER_BAD_REQUEST` 仅 Provider 请求级错误 |
| 4 | v1 流式 ToolCall | 不要求；文本可流式，工具回合非流式 |
| 5 | 能力声明 | 值/证据分离；三层交集；Provider Profile + Run Capability Snapshot |
| 6 | Ollama 能力探测 | v1 不主动探测；显式模型清单；未知按不支持 |
| 7 | OpenAI-compatible 多 choice | 一律拒绝；`n=1`；不默认 choices[0] |
| 8 | 重试 | 3 次尝试/2 次重试/20 秒等待/Retry-After 上限 10 秒 |
| 9 | DeepSeek 版本证据 | 独立非敏感证据结构，见 §11.3 |
| 10 | generateToolTurn 限流 | 必须统一进入 Shared Provider Execution Policy |

### 11.2 六项契约补充（已落实）

| # | 补充 | 落点 |
|---|---|---|
| 1 | Schema Snapshot 权威链 | §2.3、§3.5、GAP-13/14 |
| 2 | Adapter 无幂等读回权 | §3.5、P2-C-22 |
| 3 | cancellation_signal 不持久化 | §2.4、P2-C-23 |
| 4 | Locality Endpoint 判定 | §6.2、P2-C-13 |
| 5 | 能力声明与运行时证据持久化关系 | §4.3、§6.1、P2-C-24 |
| 6 | §9 差异证据属性 | §9 表格（ID/现状/目标/证据/基线/状态/归属） |

### 11.3 DeepSeek 版本证据字段

| 字段 | 作用 |
|---|---|
| `provider_id` | `deepseek` |
| `adapter_version` | 适配器契约版本 |
| `endpoint_profile_id` | Endpoint 配置标识，不含密钥 |
| `protocol_version` | OpenAI-compatible 协议版本 |
| `requested_model` | 请求模型标识 |
| `reported_model` | 服务端返回模型标识 |
| `model_version_fixed` | 是否可固定版本 |
| `capability_profile_version` | 能力声明版本 |
| `parameter_profile_hash` | 参数配置摘要 |
| `tool_schema_version` | Tool Schema 版本 |
| `observed_at` | UTC 时间 |
| `evidence_status` | declared / verified / unknown |

- 服务端不能提供可固定版本时：`model_version_fixed=false`。
- 不得把模型别名伪装成固定模型版本。
- 证据记录与凭据严格分离；P1 的 Endpoint、参数、Schema、测试集、时间追溯要求仍有效。

## 12. 非目标与授权状态

- 不实现 Provider/Adapter/ModelRouter。
- 不修改运行代码、依赖、配置。
- 不连接 Ollama/DeepSeek，不使用真实凭据，不发网络请求。
- 不执行 Mock/静态验证。
- 不建立 fixture，不执行 PG/X。
- 不做 UI、发布门禁、C4、Office/PDF/多文件。
- 不修改 P1 冻结文件。
- P2 设计未冻结；P2 实现未授权；P6 未授权。

### 12.1 本轮验证定性

| 验证项 | 结果 | 能证明什么 |
|---|---|---|
| `npm run test:docs` | 21/21 PASS | 文档测试通过 |
| `npm run arch:lint` | PASS | 架构静态检查通过 |
| `git diff --check` | clean | 差异格式检查通过 |
| `npm test` | 未重跑 | 本轮没有新的全量测试证据 |
| Mock / 静态契约验证 | 未执行 | 尚无运行级契约验证证据 |
| 真实 Provider | 未接入 | 没有真实模型通信证据 |

**结论：P2 v2 设计草案完成，文档与架构检查通过，等待设计冻结评审；不构成契约已验证。**

## 13. 评审出口

P2 设计冻结需要：

1. 本文 §2～§8 的契约、能力模型、Endpoint 判定、重试规则完成评审；
2. §9 差异证据状态被接受为 P6 输入；
3. §10 验证方案与 §11 决定有结论；
4. 确认没有引入第二套授权/执行/恢复路径；
5. P2 评审签字。

P2 冻结不等于 P3 测试执行、P6 实现或真实 Provider 接入授权。
