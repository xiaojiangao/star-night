# P2 Provider 接口契约与能力声明 — 设计修订稿 v2.3.3（冻结前最终复核补强）

> 日期：2026-11-17
> 状态：**P2 v2.3.3 设计冻结基线；P2 设计冻结已批准（2026-11-18）；未运行验证、未授权实现。**
> 唯一设计基线：P1 tag `provider-gate-p1-frozen` → `ceeed35` → 设计冻结提交 `c7d925b`
> P2 评审基线：`25882e7`（v2 草案）；评审记录 `42eb73a`；v2.3 提交 `ef58684`；v2.3.1/v2.3.2/v2.3.3 工作区修订
> 检查基线：`d0cd9b8`（代码与 `c7d925b` 一致，差异仅为文档提交）
> 变更控制：不修改 P1 冻结内容；与 P1 冲突以 P1 为准，变更走新版本或独立提案。
> 授权边界：只读 P1 与现有 Kernel 契约；只写设计；不执行 Mock/静态验证；不连接 Ollama/DeepSeek；不使用凭据；不发网络请求。

## 0. 本轮修订摘要

| 评审意见 | 处理 |
|---|---|
| 本地 callId 生成 | 采纳 `local:<turn_id>:<rawIndex>`，增加 `provider:` 命名空间 |
| payload_hash 归属 | 唯一由 Kernel 计算，Provider/Adapter 不得提交可被信任的 hash |
| 新增错误码 | v2.1 四个全部采纳；v2.2 因 R-03 增加 `PROVIDER_CIRCUIT_OPEN` |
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
| Locality 必须落实到实际网络连接与出口事实 | §6.2、§6.2.1 |
| Provider 原生 call_id 编码可逆、确定性、无碰撞 | §3.5 |
| Schema Snapshot 足以复现当时模型可见工具定义 | §2.3 |
| 重试预算服从总 deadline，超时不通过新身份绕过幂等 | §8.2 |
| 恢复使用持久化 Capability Snapshot 与 RouteDecision | §4.3、§6.3 |

### 0.2 v2.3 冻结前修订范围

- 保留 v2.1 的 B-01～B-06 关闭、C-01～C-08 决策。
- 保留 v2.2 的 R-01～R-11 关闭/决策。
- 关闭 Q-01 Circuit Breaker 状态语义、Q-02 Provider Turn 崩溃边界；逐项矩阵见 §20。
- 处理 Q-03～Q-06 四项收口；逐项矩阵见 §20。
- 新增 P2-C-51～P2-C-56 契约验证用例，见 §10。
- 兼容性复核见 §17；修订记录见 §18。
- 本轮不冻结、不执行验证、不进入实现。

### 0.3 v2.3.1 最终文字修订

- §7.4：明确 `max_tokens` 下 `tool_calls` 缺失、空数组、`null`、非空数组的四种处理。
- §5.3：明确 OpenAI-compatible v1 的 `message.role` 必须为 `assistant`，否则协议错误。
- P2-C-28 同步覆盖上述两种输入边界。
- 两处修订记录见 §21；不冻结、不执行验证。

### 0.4 v2.3.2 最终收口

- §8.4：half-open 探测资格的原子获取、租约、异常释放与冷却约束。
- §8.5：一次响应多个 ToolCall 的接收事务原子性与部分持久化恢复。
- §3.2.1：`provider_options` v1 白名单/字段分类；未知与冲突字段拒绝。
- §8.2：Retry-After HTTP-date 的系统时钟异常判定边界。
- §22/§23：G 项收口矩阵与全量追溯矩阵；不冻结、不执行验证。

### 0.5 v2.3.3 最终复核补强

- G-01：租约到期即取消在途探测；取消失败也不接受结果；冷却与状态转换原子提交。
- G-02：`toolcalls_persisted` 与全部 ToolCall 接收记录同事务提交；这是唯一规范路径，替代协议需单独设计评审。
- G-03：v1 `provider_options` 默认拒绝未列字段；Adapter 白名单需契约评审后启用。
- G-04：墙钟/单调时钟差值只检测 HTTP-date 处理期间跳变，不证明 UTC 绝对准确；delta-seconds 不受影响。
- §8.5：`prepared → requested` 使用持久化 CAS；原工作者或接管 prepared 的恢复工作者中，唯一胜出者获得一次性发送资格；进入 requested 后恢复者不得重新取得。
- 不新增决策编号；不冻结、不执行验证。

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
- 保存定义内容摘要：`content_digest = SHA-256(canonical_json(模型可见定义))`；
- 摘要算法固定为 `sha256-jcs-v1`（RFC 8785 JCS canonical JSON）；
- 保存 `snapshot_id`、`snapshot_version`、生成时间与 Run/turn 关联；
- 保存 `tool_schema_version` 与 `tool_version`；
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
parameters          温度、最大输出等（见 §3.2.1）
deadline            绝对 UTC epoch 毫秒（deadline_epoch_ms）
cancellation_signal 运行时 AbortSignal，不持久化
locality_policy     local-only | cloud-allowed
```

补充：

- `turn_id` 由 Kernel 生成并持久化；Provider 不得生成或改写。
- `deadline` 是绝对 UTC epoch 毫秒；进程内计算可使用单调时钟，但契约值是绝对时间。
- Provider 不得延长、重定义或绕过 `deadline`；重试等待受其约束。
- `tools` 只含 `name`、`description`、`inputSchema`；内部 `schemaVersion`、Handler、权限、超时、审批策略不得发给模型。
- `locality_policy` 是持久化策略快照，Provider 不得重新读取全局配置。
- 凭据只经 Provider 配置/SecretStore 注入，不进入 messages、tools、日志或 ToolResult。

#### 3.2.1 parameters v1 最小字段

| 字段 | 类型 | 必填 | 单位/说明 |
|---|---|---|---|
| `temperature` | number | 否 | 0～2，默认由 Provider Profile 决定 |
| `max_output_tokens` | integer | 否 | tokens，正整数 |
| `stop` | string[] | 否 | 停止序列 |
| `tool_choice` | `auto` / `none` / `required` / `{name}` | 否 | 工具选择策略 |

未列出的 Provider 专有参数必须放在 `parameters.provider_options`。`provider_options` 只能影响模型生成行为，不得覆盖或改变：

- Endpoint、代理配置、连接目标；
- SecretStore、认证配置或凭据；
- Locality / `locality_policy`；
- Retry、Deadline、Circuit Breaker；
- TLS、重定向或连接池策略；
- Tool Schema、工具权限、审批策略或执行路径。

- `provider_options` 不得覆盖由 Kernel/ProviderRequest 管理的字段：`model`、`messages`、`tools`、`stream`、`n`、`tool_choice` 等。
- 参数合并顺序不得改变显式请求参数；同名键冲突必须拒绝，或按明确白名单处理。
- 不允许静默覆盖；任何覆盖尝试都进入审计并拒绝请求。
- v1 P2 只冻结白名单机制，不冻结具体字段；**默认白名单为空，未列明字段一律拒绝**。
- 每个 Adapter 必须在 P2/P6 契约评审中提交其 v1 白名单（字段、类型、范围、默认值、可选性）；批准前 `provider_options` 采用 deny-all。
- 白名单类别仅限采样/生成控制；文档中的字段名仅为示例，不构成允许。
- 每个 Adapter 必须声明允许键、类型、默认值和取值范围；未知键、冲突键一律拒绝，不得透传。
- 新增允许字段必须提升 Adapter 契约版本并重新评审，不能运行时临时扩展。
- 违反任一限制：拒绝请求，不进入 Provider 调用。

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

#### 3.3.1 usage v1 最小字段

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `provider` | string | 是 | Provider 标识 |
| `model` | string | 否 | 服务端返回模型标识 |
| `input_tokens` | integer | 否 | 输入 tokens |
| `output_tokens` | integer | 否 | 输出 tokens |
| `cache_read_tokens` | integer | 否 | 缓存读取 tokens |
| `cache_write_tokens` | integer | 否 | 缓存写入 tokens |
| `total_tokens` | integer | 否 | 总 tokens；缺省时由 Kernel 按可用字段计算 |

#### 3.3.2 error v1 结构

`finish_reason=error` 时 `error` 必填；其他 finish_reason 下若携带 error，视为失败状态，不得同时交付 ToolCall。

```text
ProviderError {
  code              Kernel 归一化错误码（必须是标准码）
  provider_code?    Provider 原始错误码，仅供诊断
  message           脱敏错误信息
  retryable         布尔建议值；最终是否重试由 Shared Policy 决定
  provider_status?  HTTP 状态码（如有）
  details?          结构化、脱敏、可机器处理的附加信息
}
```

- `code` 必须是 Kernel 标准错误码；上层业务、重试与分类逻辑只能依赖 `code`。
- `provider_code` 只用于诊断和证据，不得直接驱动重试、分类或用户可见决策。
- `details` 不得含凭据、Approval Token、完整 Prompt 或未脱敏用户内容。
- `retryable` 不能覆盖 §8.2 的重试禁令（如认证错误、已交付流式事件、已持久化 ToolCall）。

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
2. Provider 原生 id 字段存在、非 `null`、且长度大于 0 时（包括仅含空白的字符串）：

```text
callId = "provider:" + base64url(UTF-8(native_call_id))
```

- 编码必须可逆、确定性、无损；同一原生 id 永远得到同一编码。
- 固定使用 RFC 4648 §5 Base64URL，无填充（no padding）、无换行。
- 输入是原生 id 的 UTF-8 字节；不做 `trim`、大小写折叠、Unicode 归一化、字符替换或截断。
- 仅含空白的字符串仍是原生 id，不得隐式转换为缺失；若某 Provider 规定空白 id 非法，由该 Adapter 明确拒绝。
- 编码必须能区分任意两个不同原生 id，不得因长度截断产生碰撞。
- 原生 id 非字符串类型：`PROVIDER_PROTOCOL_ERROR`。
- 原生 id 无效 Unicode、孤立代理项或无法编码：`PROVIDER_PROTOCOL_ERROR`，不得当作“缺失”处理。

3. 仅当 Provider 字段不存在、值为 `null` 或为零长度字符串时：

```text
callId = "local:" + turn_id + ":" + rawIndex
```

4. `provider:` 与 `local:` 命名空间不同，避免原生/本地 id 碰撞。
5. 原生 id 重复：Adapter 只报告“重复原生 ID 候选”，保留原始顺序与候选信息；不得基于 `name + arguments` 或任何本地比较自行判定“相同”或“冲突”。
6. Adapter 不比较 payload、不计算 hash、不访问数据库、不做幂等读回，也不得形成第二套身份裁决规则。
7. Kernel 在本回合 Schema Snapshot 下解析规范工具名、权威校验参数、计算 `payload_hash`，并在 P1 唯一约束事务内决定幂等读回或 `TOOL_CALL_IDENTITY_CONFLICT`。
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
| Run Capability Snapshot | Run/Wait/Checkpoint 持久化 | 本次请求采用的能力值、证据引用、声明版本/摘要 |
| RouteDecision | Run/Wait/Checkpoint 持久化 | 路由与 locality 决策，按 P1 要求 |

Capability Snapshot 必须可追溯证据版本，不能只保存可被后续覆盖的 Profile ID：

```text
provider_profile_ref        { id, version, digest }
model_profile_ref           { id, version, digest }
capability_declaration_ref  { version, digest }
capability_snapshot_id
observed_at
```

- `digest` 使用 canonical JSON + SHA-256（`sha256-jcs-v1`）。
- Profile 后续修改不得改变历史 Snapshot 的解释。
- Run Capability Snapshot 与 RouteDecision 不得复制凭据、Endpoint 密钥或未脱敏配置。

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
| 终止 | `done_reason`；映射与 ToolCall 一致性见 §7.4 |
| 流式 | v1 工具回合非流式；文本流式不携带可执行 ToolCall |
| locality | 仅受支持 loopback 视为 local；非 loopback 按 cloud 处理 |
| 能力 | 显式模型清单；不因 Ollama 名称或 tags 推定支持 |

### 5.3 OpenAI-compatible

| 项 | 契约 |
|---|---|
| Endpoint | `/chat/completions` |
| ToolCall 形态 | `choices[0].message.tool_calls[]`，`function.arguments` 为 JSON 字符串 |
| call_id | `tool_calls[].id`；重复按 §3.5 处理 |
| 终止 | `finish_reason`：`tool_calls`/`stop`/`length`/`content_filter`；映射与 ToolCall 一致性见 §7.4 |
| 请求 choice | 设置 `n=1` |
| 响应 choice | 恰好一个有效 choice；零个、多个或结构异常均为 `PROVIDER_PROTOCOL_ERROR` |
| 流式 | v1 工具回合非流式；未来流式 ToolCall 必须满足 §7 |
| DeepSeek | 复用该边界；模型/版本/错误映射独立声明 |

不得默认取 `choices[0]`。多个 choice 会让 Kernel 无法确定哪个结果代表本次 ToolCall 提议。

单 choice 结构校验：

- `choices` 必须是长度为 1 的数组；
- 唯一元素必须是对象，且包含合法 `message`；
- `message.role`、`content`、`tool_calls`（如有）类型必须正确；
- v1 OpenAI-compatible 要求 `message.role === "assistant"`；其他角色 → `PROVIDER_PROTOCOL_ERROR`，不得转换为 Kernel ModelTurn；
- `message.content` 允许为 `null`：按空文本处理，不视为协议错误；
- `tool_calls` 缺失与空数组在“无工具调用”语义下等价；`tool_calls=null` **不**纳入该等价，按 `PROVIDER_PROTOCOL_ERROR`；
- `finish_reason=tool_use` 时，`tool_calls` 缺失、`null`、空数组均拒绝，不得产生空工具回合成功；
- 每个 `tool_call` 必须包含 `type="function"`、非空 `function.name`、字符串 `function.arguments`；缺失或类型错误 → `PROVIDER_PROTOCOL_ERROR`；
- `finish_reason` 必须存在且属于 §7.4 已知映射；
- 必需字段缺失、类型错误、终止原因未知：`PROVIDER_PROTOCOL_ERROR`；
- 不得因为数组长度为 1 就跳过元素结构校验。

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
- 连接时必须校验实际 Socket Peer Address，不能只校验预解析结果；解析在连接时变化即拒绝，防止 DNS rebinding。
- 解析通过后固定目标地址并连接到该地址，不允许客户端在校验后再次自行解析（避免 TOCTOU 窗口）。
- `HTTP_PROXY`、`HTTPS_PROXY`、`ALL_PROXY` 等环境代理不得自动用于 local-only 请求；`NO_PROXY` 不得作为放行依据。
- v1 禁止 local-only 使用显式代理；若未来引入，必须有独立的本地出口验证契约，不能复用当前 loopback 判定。
- 重定向默认禁止；不得跟随重定向逃逸到非 loopback；即使是 loopback 重定向也必须重新验证。
- 连接池复用必须保留原连接的出口验证证据；验证上下文变化时不得复用旧连接。
- TLS 必须保留正常证书与主机名验证；不得因固定 IP 或 loopback 而绕过。
- 连接目标、解析结果、代理路径或重定向路径任一变化，都必须重新验证；不能沿用旧的 local 判定。
- Endpoint Profile 变更必须重新路由并重新校验。
- 无法证明直连受支持的 loopback Endpoint：拒绝请求，不自动使用代理、备用 Endpoint 或云端。

### 6.2.1 Locality 执行主体与证据链

| 主体 | 责任 |
|---|---|
| ModelRouter | 设定 `locality_policy`、生成 RouteDecision；不得依据 Provider 名或配置标签声明 local |
| EndpointResolver | 解析 Endpoint 全部地址；拒绝任一非 loopback；检测并拒绝环境/显式代理；返回固定目标地址、已验证地址集与解析证据 |
| ProviderTransport / 连接层 | 只连接固定目标地址；校验 Socket Peer Address；禁用自动代理；禁止跟随重定向；连接池复用时校验出口证据；保留 TLS 主机名验证；失败关闭 |
| Kernel | 持久化 policy/RouteDecision/Capability Snapshot；保存出口证据；恢复时复用，不重新推断 |
| 审计 | 记录解析结果、固定目标地址、Socket Peer、代理是否启用/类型/是否拒绝、连接池复用、重定向尝试、出口证据；证据缺失即失败关闭 |

- 任何组件不得绕过 EndpointResolver 自行建立连接。
- 审计代理配置时只记录是否启用、代理类型、是否被拒绝等必要信息；不得记录包含用户名、密码、Token 或其他认证信息的代理 URL。
- EndpointResolver 是契约角色，可由 ProviderTransport/网络层内部实现；不要求新增独立服务或第二套执行路径。
- “配置为 local”不等于“连接层已证明 local”。
- 连接目标、解析结果或重定向路径任一变化，都必须重新验证并重新路由。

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

### 7.2 StreamEvent 结构

```text
StreamEvent =
  | { type: "start",           request_id, turn_id }
  | { type: "delta",           text }
  | { type: "tool_call_start", index, callId?, name? }
  | { type: "tool_call_delta", index, arguments_delta }
  | { type: "tool_call_end",   index, callId?, name, arguments }
  | { type: "end",             finish_reason, usage? }
  | { type: "error",           error: ProviderError, finish_reason? }
```

- 必须有且只有一个终止事件：`end` 或 `error`；终止后不得再发事件。
- v1 文本流式只发 `start`、`delta`、`end`、`error`。
- v1 工具回合非流式，不产生 `tool_call_*` 事件。
- 若 v1 Adapter 收到/产生 `tool_call_*` 事件，视为不支持或 `PROVIDER_PROTOCOL_ERROR`；除非能力声明明确 `streaming_tool_calls=supported`（不在 v1 要求内）。

### 7.3 ToolCall 交付规则

通用条件：

1. 终止证据必须符合路径（见 §7.3.1 / §7.3.2）；
2. 身份、名称完整；
3. 参数 JSON 可解析且为对象；
4. 参数通过 Kernel Schema Snapshot 校验；
5. 同一回合内 call id 无冲突；
6. `finish_reason` 与 `tool_calls` 组合符合 §7.4。

任何一项不满足：不得进入派发链路。

#### 7.3.1 非流式 `generateToolTurn`

- 终止证据是**完整 `ProviderResponse`**，不要求 `tool_call_end`。
- 必须满足：`finish_reason=tool_use`；`tool_calls` 为非空数组；每个调用身份、名称、参数完整；Kernel Schema Snapshot 校验通过。
- 任一调用不完整：`TOOL_CALL_INCOMPLETE` 或对应显式错误，不交付部分调用。
- 结构完整但 `finish_reason` 不是 `tool_use`：按 §7.4 拒绝，不得把 ToolCall 当作有效提议。

#### 7.3.2 流式 ToolCall（未来，不在 v1）

- 终止证据必须同时包含 `tool_call_end` 与协议终止事件。
- 截断、缺终止证据、参数不完整：`TOOL_CALL_INCOMPLETE`，不交付。
- 不得在终止事件后继续接受或派发调用。
- 只有在能力声明 `streaming_tool_calls=supported` 且通过完整校验时才允许。

### 7.4 finish_reason 与 ToolCall 一致性矩阵

| finish_reason | tool_calls | 处理 |
|---|---|---|
| `tool_use` | 非空 | 允许交付；空数组视为 `PROVIDER_PROTOCOL_ERROR` |
| `end` | 必须为空 | 非空 → `PROVIDER_PROTOCOL_ERROR` |
| `max_tokens` | 缺失或 `[]`：无 ToolCall；`null`：协议错误；非空数组：一律不交付 | 缺失/`[]` 允许文本 partial；`null` → `PROVIDER_PROTOCOL_ERROR`；非空 → `TOOL_CALL_INCOMPLETE`，无论结构是否看似完整均不放行 |
| `refusal` | 必须为空 | 非空 → `PROVIDER_PROTOCOL_ERROR` |
| `timeout` | 必须为空 | 非空 → `PROVIDER_PROTOCOL_ERROR`；模型通信超时 → `PROVIDER_TIMEOUT` |
| `canceled` | 必须为空 | 非空 → `PROVIDER_PROTOCOL_ERROR`；用户取消 → `PROVIDER_CANCELED` |
| `error` | 必须为空 | 非空 → `PROVIDER_PROTOCOL_ERROR`；`error` 对象必填 |
| 未知值 | — | `PROVIDER_PROTOCOL_ERROR` |

Provider 原生终止映射：

| Provider | 原生值 | 映射 |
|---|---|---|
| Ollama | `stop` 且无 tool_calls | `end` |
| Ollama | `stop` 且有 tool_calls | `tool_use` |
| Ollama | `length` | `max_tokens` |
| Ollama | 未知 `done_reason` | `PROVIDER_PROTOCOL_ERROR` |
| OpenAI-compatible | `tool_calls` | `tool_use` |
| OpenAI-compatible | `stop` | `end` |
| OpenAI-compatible | `length` | `max_tokens` |
| OpenAI-compatible | `content_filter` | `refusal` |
| OpenAI-compatible | 未知 `finish_reason` | `PROVIDER_PROTOCOL_ERROR` |

**结构完整的 ToolCall 不能覆盖 `finish_reason` 的终止状态；`finish_reason` 优先。**

- `max_tokens` 下“`tool_calls` 字段存在”不等于“存在实际调用”；`[]` 与缺失按无调用语义处理，`null` 为协议错误。
- JSON 可解析 ≠ 流式消息完整。
- 用户取消 → `PROVIDER_CANCELED`；deadline 超时 → `PROVIDER_TIMEOUT`；不得混用。

## 8. 错误映射与重试

### 8.1 错误码

P1 已有错误码保持有效。P2 采纳以下增量：

| 错误码 | 使用条件 | 可重试 |
|---|---|---|
| `PROVIDER_PROTOCOL_ERROR` | 未知 finish_reason、响应结构错误、多 choice | 否 |
| `TOOL_CALL_INCOMPLETE` | 流式截断、缺少终止证据、参数不完整 | 否 |
| `PROVIDER_BAD_REQUEST` | Provider 明确返回请求参数错误 | 否 |
| `LOCALITY_POLICY_MISSING` | 策略缺失、损坏、版本未知 | 否 |
| `PROVIDER_CIRCUIT_OPEN` | Circuit Breaker 处于 open，未发起 Provider 请求 | 否（冷却后半开探测） |

- `PROVIDER_BAD_REQUEST` 只表示 Provider 返回的请求级错误。
- Kernel 本地 Schema 校验失败仍然是 `TOOL_CALL_ARGUMENTS`/ToolRuntime 校验错误，不得映射成 `PROVIDER_BAD_REQUEST`。
- `PROVIDER_CIRCUIT_OPEN` 是本地保护状态，不是服务端 429；不得与 `PROVIDER_RATE_LIMIT` 混用。
- 以上错误码是 P2 增量契约，不修改 P1 冻结文本。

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
- `Retry-After` 支持 HTTP delta-seconds 与 HTTP-date 两种形式。
- HTTP-date 以本机 UTC 当前时间计算等待；系统时钟异常或无法可靠判断时安全失败，不得提前重试。
- v1 时钟异常判定至少包括：请求期间墙钟回拨/跳变超过 5 分钟；UTC 时间不可用；平台时间源报告未同步或不可信；等待时间计算溢出或无法解析。
- 墙钟跳变检测使用墙钟与单调时钟差值：`wall_elapsed = wall_after - wall_before`，`monotonic_elapsed = monotonic_after - monotonic_before`；`abs(wall_elapsed - monotonic_elapsed) > 5 分钟` → `clock_untrusted`。
- 本机制只检测 Retry-After HTTP-date 处理期间的墙钟跳变，**不构成系统 UTC 时间绝对准确的证明**。
- 系统无法提供可信时间基准时，HTTP-date 按安全失败处理；delta-seconds 仍使用单调时钟进行相对等待。
- 单调时钟不可用或测量结果异常：安全失败，不得重试。
- `delta-seconds` 使用相对等待，不依赖 UTC 绝对时间；不得因 HTTP-date 的时钟异常规则被误判或拒绝。
- 时钟异常：不重试，返回原始终止错误并在 details 标记 `retry_after_clock_untrusted`。
- 非法、负数、无法解析的 HTTP-date：不得重试，details 标记 `retry_after_invalid`。
- 已过期 HTTP-date 是**有意的保守不重试**，不是解析错误；details 标记 `retry_after_expired`。
- 解析后的等待时间必须同时经过 10 秒上限与总 deadline 检查；超出即停止，不得截短后提前请求。
- 重试条件：
  - 429：有界重试；
  - 可重试的瞬时 5xx：有界重试；
  - 认证错误、参数错误：不重试；
  - 已向上层交付流式事件：禁止透明重试；
  - 已接收并持久化 ToolCall：不能通过 Provider 重试重新派发。
- Provider 请求重试必须复用原 `request_id` 与 `turn_id`；只有新的逻辑模型回合才生成新 `turn_id`。
- 重试不得产生新 ToolCall 身份，也不得通过新请求绕开原回合的幂等与冲突约束。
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

### 8.4 Circuit Breaker v1 行为

Circuit Breaker 是 Shared Execution Policy 的一部分，不改变 locality、Provider 选择、deadline 或 ToolCall 身份。

| 项 | v1 默认/规则 |
|---|---|
| 状态 | `closed` / `open` / `half-open` |
| 计数口径 | 按**逻辑 Provider 请求**计数，不按底层重试次数 |
| 失败窗口 | 60 秒滑动窗口 |
| 失败阈值 | 窗口内 3 次逻辑请求失败 |
| 冷却 | 30 秒 |
| 半开探测 | 1 个逻辑请求 |
| `closed` + 可重试终止失败 | 记录一次失败，保留窗口内其他有效失败 |
| `closed` + 成功 | **不清空整个失败窗口**；该请求不增加失败，窗口自然滑动 |
| `open` + 冷却未结束 | 拒绝请求，不发网络请求；返回 `PROVIDER_CIRCUIT_OPEN` |
| `half-open` + 唯一探测成功 | 关闭熔断，清空历史失败 |
| `half-open` + 探测失败 | 重新打开，重置冷却 |

- 一次逻辑请求最多计一次失败。
- 只有请求经过允许的重试后仍以可重试终止失败结束，才增加失败计数。
- 认证错误、参数错误、协议错误不计入可重试失败。
- 半开探测请求按一个逻辑请求计数；并发请求不得重复结算同一逻辑请求。
- 隔离键：`provider_id + endpoint_profile_id + protocol_version`；默认不包含 model。底层连接与服务可用性按 Endpoint 隔离，模型能力问题不得触发整个 Endpoint 熔断。
- `open` 时不发起 Provider 请求；返回 `PROVIDER_CIRCUIT_OPEN`，`details.reason="circuit_open"`。不得伪装成服务端 429。
- `half-open` 只允许一个有效探测请求。
- 探测资格必须通过持久化状态的原子 compare-and-set/事务获取，不能只依赖内存布尔值。
- 探测资格是带租约的占位：`probe_token`、`owner_request_id`、`generation`、`acquired_at`、`expires_at`。
- 探测租约 TTL 默认 30 秒，且不得超过请求 deadline。
- 多个并发请求同时看到 `half-open` 时，只有一个能取得探测资格；其余返回 `PROVIDER_CIRCUIT_OPEN`，`details.reason="half_open_probe_in_progress"`。
- 探测超时、用户取消或进程退出：按租约过期/恢复释放资格，视为无成功证据，重新进入 `open` 并受冷却时间约束；不得立即放行第二个探测。
- v1 采用方案 A：租约到期即取消在途探测；Transport 必须终止该请求。
- 取消失败或终止延迟，也不得接受该请求结果；其结果只能审计。
- 租约过期清理、探测资格释放与进入 `open` 必须在同一原子事务中完成；冷却从该事务提交时刻开始计算。
- 探测结果必须携带匹配的 `probe_token` 与 generation；过期/不匹配的探测结果只能记录审计，不能关闭或重置熔断状态。
- 熔断状态必须带 generation/version；generation 是**状态转换 fencing 标识**，不是普通计数器。
- 每个逻辑请求发起时记录当前 generation；closed→open、open→half-open、half-open→closed/open 等状态转换必须递增 generation。
- 请求结算时，只有 generation 仍匹配，才允许修改当前熔断状态；不匹配只能记录审计。
- 已过期 generation 的迟到成功或失败，不得清空、增加或重置新一代状态的计数。
- `half-open` 只能有一个有效探测请求；探测期间其他请求不得进入半开。
- 已发出的并发请求按发起时的 generation 结算；generation 已变化时，不得用其迟到结果改变当前熔断状态。
- 该 generation 仅用于熔断状态 fencing，不等于 P1/B4.4 的 execution/control generation。
- 这些是 v1 默认值，可作为显式配置，但不得按请求临时覆盖，也不得改变 Locality 或重试身份语义。
- Circuit Breaker 打开不等于 Provider 认证/参数失败，不得触发凭据重配或 Provider 切换。

### 8.5 Provider Turn 恢复语义

同进程的 Provider 请求重试，与进程重启后的恢复重放是两个不同概念。重启后不得自动延续同进程重试。

发送前必须满足严格顺序：

```text
prepared 持久化
  → requested 持久化
  → 才允许发起网络请求
```

- `prepared` 状态禁止任何网络发送。
- `prepared → requested` 必须通过持久化 CAS/条件更新完成；只有成功推进的唯一工作者取得发送资格。
- 该工作者可以是原工作者，也可以是在原工作者退出后接管 `prepared` 记录的恢复工作者。
- CAS 失败者不得发送，也不得通过创建新 `request_id`/`turn_id` 绕过。
- 多个恢复工作者不得同时把同一 `prepared` 记录推进到 `requested`；失败者不得发送网络请求。
- 记录一旦进入 `requested`，任何恢复工作者均不得重新取得发送资格或重发请求；无法证明未发送时进入 `unknown`。
- `requested` 的恢复处理不能重新授予发送资格。
- `response_persisted` 之后只能从已持久化的原响应继续处理，不能重新请求模型。
- CAS 只保证发送资格唯一性，不保证网络请求与数据库提交的原子性；两者之间的崩溃窗口仍由 `unknown` 和禁止自动重放兜底。
- `requested` 状态即使实际请求尚未发出，恢复也按 `unknown` 处理。
- `response_persisted` 必须表示响应内容已可靠落盘，而不是仅收到 HTTP 响应。

Provider Turn 持久化状态（持久化到 Run/turn 关联记录，不得只存在内存）：

```text
prepared → requested → response_received → response_persisted → toolcalls_persisted
                    └→ unknown（响应状态无法确认）
```

| 持久化状态 | 含义与恢复处理 |
|---|---|
| `prepared` | 已持久化 Turn 意图，尚未进入发送阶段；可按原 `request_id`/`turn_id` 继续 |
| `requested` | 已记录发送意图；持久化与实际发送之间没有原子性保证。**无法证明未发送时按 `unknown` 处理**，不得自动重新请求 |
| `response_received` | 已收到响应，但没有可靠持久化副本；恢复按 `unknown` 处理，不得重发 |
| `response_persisted` | 完整响应已持久化；使用原响应继续，不重新请求。无 ToolCall 的文本回合可在此终态 |
| `toolcalls_persisted` | Kernel 已持久化 ToolCall 接收记录；按 P1 身份、幂等与恢复规则处理，不重新派发 |
| `unknown` | 响应状态无法确认；不得自动创建新 `turn_id` 或自动重放；必须由宿主显式处理并留证 |

- `requested` 不等于“请求已实际发送”，不得仅凭该状态判定可以安全重试。
- 在 ToolCall 持久化之前崩溃：恢复可以消费已保存的响应，但不得再次调用 Provider。
- `response_persisted` 到 `toolcalls_persisted` 的中间链路：
  `Kernel 解析原响应 → Schema Snapshot 校验 → P1 唯一约束事务 → toolcalls_persisted`。
- 该中间链路崩溃时，必须从已持久化的原始响应继续处理；不得重新请求模型，也不得绕开 P1 身份与 hash 裁决。
- 一次 ProviderResponse 包含多个 ToolCall 时，全部有效 ToolCall 的接收记录必须在**同一个 P1 事务**中完成；任一调用 Schema 失败、身份冲突或唯一约束失败，整个接收事务失败，不产生部分持久化。
- `toolcalls_persisted` 必须表示本次响应中的**全部有效 ToolCall** 都已完成 P1 接收裁决，而不是只写入其中一部分。
- `toolcalls_persisted` 状态标记必须与全部 ToolCall 接收记录在同一事务提交：
  1. 校验本次响应全部 ToolCall；
  2. 执行 P1 身份与 `payload_hash` 裁决；
  3. 写入全部 ToolCall 接收记录；
  4. 将 Provider Turn 标记为 `toolcalls_persisted`；
  5. COMMIT。
- 任一环节失败，全部回滚；不得出现“接收记录已提交但 Turn 仍为 `response_persisted`”。
- 同事务是 v1 的**唯一规范路径**。若既有 P1 模型确实无法同事务，属于例外路径，不得在本契约内自行实现；必须单独设计评审并明确批准后，方可定义替代协议。
- 任何替代协议不得把 P1 幂等读回扩展为 Provider Adapter 自己的第二套接收账本。
- 如果实现出现部分持久化，视为协议违规：恢复不得派发任何未完成项，必须按 P1 证据/恢复规则标记不一致，禁止第二次派发。
- 恢复重复处理原响应时，必须继续依赖 P1 唯一约束与 `payload_hash` 裁决；已接收项幂等读回，冲突项拒绝，不得产生第二次派发。
- `toolcalls_persisted` 只说明 ToolCall 接收记录已持久化，不代表 Claim、Handler、C3.1 Receipt 或业务执行成功。
- 状态未知时，不得通过新 `turn_id` 重新生成并伪装成原结果。
- 恢复动作不得绕过 P1 唯一约束、Claim、B4.4 或 C3.1 恢复规则。
- v1 不新增第二套恢复状态机；该状态是 Provider Turn 的持久化投影，执行恢复仍归既有 Kernel 链路。

## 9. 现状差异与证据状态

检查基线：`d0cd9b8`（代码与 `c7d925b` 一致，差异仅为文档提交）。

| ID | 现状 | 目标契约 | 证据位置 | 状态 | 归属 |
|---|---|---|---|---|---|
| GAP-01 | 未知 finish_reason 默认 `end` | `PROVIDER_PROTOCOL_ERROR` | `src/core/providers/tool-adapter.js#normalizeStopReason` | 已确认（代码阅读） | P6 |
| GAP-02 | 重复 callId 生成新 id | Adapter 仅报告重复原生 ID；Kernel 解析 Schema、校验参数并用 `payload_hash` 与唯一约束裁决，不重命名 | `src/core/providers/tool-adapter.js#normalizeProviderTurn` | 已确认（代码阅读） | P6 |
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
| P2-C-24 | 能力声明持久化 | Profile 本地；Snapshot/RouteDecision 在 Run；含 Provider/Model/declaration 版本+摘要；不含密钥 |
| P2-C-25 | 三方法共享执行策略 | 均受限流/重试/熔断/截止/取消 |
| P2-C-26 | DeepSeek 版本证据 | 字段完整、可追溯、非敏感 |
| P2-C-27 | 非流式 `generateToolTurn` 完整 ToolCall | 完整 ProviderResponse + `tool_use` + Schema 通过；不要求 `tool_call_end` |
| P2-C-28 | finish_reason × toolCalls 矩阵；OpenAI 单 choice 结构 | 按 §7.4 处理；max_tokens 下缺失/`[]` 允许文本、`null` 协议错误、非空 `TOOL_CALL_INCOMPLETE`；`message.role` 必须 assistant；content=null、tool_calls 缺失/空/null、tool_call 字段完整校验；tool_use 时空调用拒绝 |
| P2-C-29 | Provider 重试身份 | 复用原 `request_id`/`turn_id`；不创建新 ToolCall 身份 |
| P2-C-30 | ProviderError 结构 | code/message/retryable/details；无敏感信息 |
| P2-C-31 | StreamEvent 结构 | 单一终止事件；v1 文本流合法；tool_call_* 按能力拒绝 |
| P2-C-32 | Locality 连接层主体与证据 | Resolver/Transport/Kernel 责任明确；证据缺失失败关闭 |
| P2-C-33 | Adapter 无 hash/身份裁决权 | 仅报告重复原生 ID；Kernel 解析、校验、计算 hash 并裁决 |
| P2-C-34 | deadline 语义 | 绝对 UTC epoch ms；重试不得延长 |
| P2-C-35 | parameters/usage 结构 | 字段、单位、可选性符合 §3.2.1/§3.3.1 |
| P2-C-36 | Base64URL 编码 | RFC 4648 §5 无填充；无 trim/大小写/归一化 |
| P2-C-37 | Schema Snapshot 摘要 | `sha256-jcs-v1`；snapshot_version；可复现 |
| P2-C-38 | Circuit Breaker 状态 | closed/open/half-open、阈值、冷却、半开探测 |
| P2-C-39 | 持久化位置 | Run/Wait/Checkpoint 一致；恢复不重新推断 |
| P2-C-40 | DeepSeek `parameter_profile_hash` | canonical JSON + SHA-256；非敏感 |
| P2-C-41 | 空白原生 callId | 非空 whitespace 仍按原始字节编码；不静默转 local；无效 Unicode 失败 |
| P2-C-42 | `HTTP_PROXY`/`HTTPS_PROXY` 环境代理 | local-only 不使用未授权代理；无法证明直连即拒绝；审计不记录代理凭据 |
| P2-C-43 | DNS 解析与实际连接目标不一致 | 固定目标地址并校验 Socket Peer；不一致拒绝 |
| P2-C-44 | Circuit Breaker 重试计数 | 一次逻辑请求最多结算一次失败，不按底层尝试计数 |
| P2-C-45 | Circuit Breaker 隔离 | 按 provider+endpoint+protocol 隔离；一个 Endpoint 熔断不误伤其他 |
| P2-C-46 | Provider 请求中途 SIGKILL | 响应未知标记 unknown；不自动重建 turn 或重放 |
| P2-C-47 | 重复原生 callId，不同 JSON 键顺序 | Adapter 只报告重复 ID；Kernel 用 Schema/hash 裁决 |
| P2-C-48 | Retry-After 非法值与 HTTP-date | 用墙钟/单调时钟差值检测 HTTP-date 处理期间跳变；不证明 UTC 绝对准确；异常/非法/过期安全停止；delta-seconds 不受影响；超限不截短提前请求 |
| P2-C-49 | `provider_options` 越界与合并优先级 | v1 默认 deny-all；Adapter 白名单经契约评审后启用；未知/冲突字段拒绝；不覆盖 Kernel 请求与安全字段 |
| P2-C-50 | ProviderError 携带原始错误码 | `code` 为 Kernel 标准码；原始码仅放 `provider_code` |
| P2-C-51 | closed 状态下成功请求 | 不清空滑动窗口内已有失败记录 |
| P2-C-52 | 半开探测原子资格、并发与迟到结果 | 唯一探测原子获取；租约到期取消在途探测；取消失败不收结果；同一逻辑请求只结算一次；旧 generation 不覆盖新状态 |
| P2-C-53 | `prepared` 状态 SIGKILL | 原工作者退出后，恢复工作者可用原 `request_id`/`turn_id` 竞争 CAS；唯一胜出者取得一次性发送资格；其他工作者不得发送 |
| P2-C-54 | `requested` 状态发送前后崩溃 | CAS 失败者不发送、不换新身份；恢复者遇 requested 不得再发送；无法证明未发送 → `unknown`；不自动重放 |
| P2-C-55 | `response_received` 无持久化副本 | 恢复不得重发，进入 `unknown` |
| P2-C-56 | `response_persisted` 与多 ToolCall 恢复 | 使用原响应；多 ToolCall 与 `toolcalls_persisted` 同事务、全有或全无，为唯一规范路径；替代需单独评审；中间崩溃不重发；恢复按 P1 幂等/冲突裁决 |

执行上述验证需单独授权；P2 设计阶段只冻结方案与预期。

## 11. 评审决定与修订对照

### 11.1 十项决定（已落实）

| # | 事项 | 决定 |
|---|---|---|
| 1 | 本地 callId | 采纳 `local:<turn_id>:<rawIndex>`；原生 id 用 `provider:` 命名空间，确定性编码，不截断/清洗 |
| 2 | payload_hash 归属 | 唯一由 Kernel 计算；Provider/Adapter 提交的 hash 不被信任 |
| 3 | 新增错误码 | v2.1 四个全部采纳；v2.2 因 R-03 增加 `PROVIDER_CIRCUIT_OPEN`；`PROVIDER_BAD_REQUEST` 仅 Provider 请求级错误 |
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
- `parameter_profile_hash = SHA-256(canonical_json(非敏感参数配置))`，算法标识 `sha256-jcs-v1`。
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
- B-01～B-06、R-01～R-05、Q-01～Q-02 已在设计层关闭；C-01～C-08、R-06～R-11、Q-03～Q-06 已决策；不等同于运行验证。

### 12.1 本轮验证定性

| 验证项 | 结果 | 能证明什么 |
|---|---|---|
| `npm run test:docs` | 21/21 PASS | 文档测试通过 |
| `npm run arch:lint` | PASS | 架构静态检查通过 |
| `git diff --check` | clean | 差异格式检查通过 |
| `npm test` | 未重跑 | 本轮没有新的全量测试证据 |
| Mock / 静态契约验证 | 未执行 | 尚无运行级契约验证证据 |
| 真实 Provider | 未接入 | 没有真实模型通信证据 |

**结论：P2 设计冻结已批准（2026-11-18）；设计基线为 v2.3.3；不构成运行验证，Mock/静态契约验证、实现与真实 Provider 均未授权。**

## 13. 评审出口

P2 设计冻结需要：

1. §14 中 B-01～B-06 六项阻断全部关闭；
2. §15 中 C-01～C-08 八项澄清全部有明确决策；
3. §19 中 R-01～R-05 五项阻断全部关闭、R-06～R-11 六项澄清全部有明确决策；
4. §20 中 Q-01～Q-02 两项阻断全部关闭、Q-03～Q-06 四项澄清全部有明确决策；
5. §21 中 F-01～F-02 两项最终文字修订关闭；
6. §22 中 G-01～G-04 四项最终收口关闭；
7. §23 追溯矩阵覆盖 R-01～R-11 与 P2-C-41～P2-C-56；
8. §10 的 P2-C-01～P2-C-56 覆盖阻断项与关键边界；
9. §17 兼容性复核通过，未引入第二套授权/执行/恢复路径；
10. P2 评审签字。

P2 冻结不等于 P3 测试执行、P6 实现或真实 Provider 接入授权。

## 14. B-01～B-06 关闭矩阵

| ID | 原问题 | 设计决策 | 正文位置 | 验证用例 | 关闭 | 影响 P1 |
|---|---|---|---|---|---|---|
| B-01 | 非流式工具回合与 `tool_call_end` 要求矛盾 | 拆分非流式/流式路径；非流式以完整 ProviderResponse + `tool_use` 为终止证据 | §7.3、§7.3.1、§7.3.2 | P2-C-27、P2-C-10 | 是 | 否 |
| B-02 | finish_reason 与 ToolCall 组合未定义 | 新增 §7.4 一致性矩阵与 Ollama/OpenAI 映射；结构完整 ToolCall 不能覆盖终止状态 | §7.4、§5.2、§5.3 | P2-C-28 | 是 | 否 |
| B-03 | 重试未绑定原 request_id/turn_id | 重试复用原 request_id/turn_id；仅新逻辑回合生成新 turn_id；不创建新 ToolCall 身份 | §8.2 | P2-C-29 | 是 | 否 |
| B-04 | error/StreamEvent 无结构 | 定义 ProviderError 与 StreamEvent 最小结构、单一终止事件、敏感信息禁令 | §3.3.2、§7.2 | P2-C-30、P2-C-31 | 是 | 否 |
| B-05 | Locality 连接层执行主体未明确 | 明确 ModelRouter/EndpointResolver/Transport/Kernel/审计责任与证据链；证据缺失失败关闭 | §6.2.1 | P2-C-32 | 是 | 否 |
| B-06 | GAP-02 措辞重新引入 Adapter hash 权威 | Adapter 只报告重复原生 ID；Kernel 解析、校验并用 payload_hash 裁决 | §3.5、§9 GAP-02 | P2-C-33 | 是 | 否 |

关闭标准：有明确决策、正文位置、验证用例、无 P1 冻结契约变更。运行验证不属于关闭条件。

## 15. C-01～C-08 决策矩阵

| ID | 原问题 | 决策 | 正文位置 | 验证用例 | 关闭 | 影响 P1 |
|---|---|---|---|---|---|---|
| C-01 | deadline 绝对/相对表示模糊 | `deadline` 固定为绝对 UTC epoch ms；进程内可用单调时钟；重试不得延长 | §3.2、§8.2 | P2-C-34 | 是 | 否 |
| C-02 | parameters/usage 无结构 | 定义 v1 最小字段、单位与可选性 | §3.2.1、§3.3.1 | P2-C-35 | 是 | 否 |
| C-03 | Base64URL 变体/填充未指定 | RFC 4648 §5、无填充、UTF-8、无 trim/大小写/归一化 | §3.5 | P2-C-36 | 是 | 否 |
| C-04 | Schema Snapshot 摘要算法未指定 | `sha256-jcs-v1`；snapshot_id/version；保存模型可见定义 | §2.3 | P2-C-37 | 是 | 否 |
| C-05 | Circuit Breaker 行为未定义 | 按逻辑请求计数；60 秒滑动窗口内 3 次逻辑请求失败；closed 成功不清窗；half-open 成功才清空；隔离键 provider+endpoint+protocol；30 秒冷却、1 次半开探测；open 返回 `PROVIDER_CIRCUIT_OPEN` | §8.4 | P2-C-38、P2-C-44、P2-C-45、P2-C-51、P2-C-52 | 是 | 否 |
| C-06 | 持久化位置表述不一致 | 统一为 Run/Wait/Checkpoint；恢复复用持久化快照 | §4.3、§6.3 | P2-C-39 | 是 | 否 |
| C-07 | DeepSeek parameter_profile_hash 算法未定义 | canonical JSON + SHA-256；非敏感摘要 | §11.3 | P2-C-40 | 是 | 否 |
| C-08 | 验证方案未覆盖全部阻断项 | 新增 P2-C-27～P2-C-40；覆盖 B-01～B-06 与关键边界 | §10 | P2-C-27～P2-C-40 | 是 | 否 |

## 16. 契约验证用例清单

- 用例总数：P2-C-01～P2-C-56，见 §10。
- 覆盖：接口权限、身份/幂等、能力模型、适配边界、Locality、流式/非流式完整性、finish_reason 矩阵、错误/流事件结构、重试身份、deadline、Circuit Breaker、持久化、DeepSeek 证据、代理/连接绑定、崩溃恢复、provider_options 边界、熔断计数与并发、Provider Turn 崩溃窗口、max_tokens 空 tool_calls 边界、message.role 校验。
- F-01/F-02 由 P2-C-28 覆盖。
- G-01～G-04 由 P2-C-52/P2-C-56/P2-C-49/P2-C-48 覆盖。
- R-01～R-11 与 P2-C-41～P2-C-56 的完整追溯见 §23。
- 本轮**未执行**；执行需单独授权。
- 验证通过不能替代 P3 固定测试集或真实 Provider 验证。

## 17. P1/B2/B3/B4.4/C3.1 兼容性复核

| 既有契约 | P2 处理 | 结论 |
|---|---|---|
| P1 Provider/Kernel 分离 | Provider 只提议；Kernel 接收/授权/执行/验证 | 兼容 |
| P1 ToolCall 身份与 payload_hash | Kernel 独占身份裁决与 hash；Adapter 只报告候选 | 兼容 |
| P1 Wait/Approval/Resume/Claim | 禁止 Provider 创建/消费 Approval 或 Claim | 无第二套机制 |
| P1 B3 Handler | 禁止 Provider 调用 Handler 或写文件 | 兼容 |
| P1 B4.4 启动恢复 | 恢复复用持久化 RouteDecision/Capability Snapshot | 无第二套恢复状态机 |
| P1 C3.1 文件事务 | P2 不接触文件写入/替换/备份 | 兼容 |
| P1 ResultVerifier | Provider 无成功判定权 | 兼容 |
| P1 Locality 单调性 | 增加连接层出口校验与责任主体 | 兼容，不放宽 |
| P1 SecretStore / DPAPI | 只禁止凭据进入模型/日志/结果；实现仍归 P6 | 兼容 |
| P1 错误码 | P2 增量码（含 `PROVIDER_CIRCUIT_OPEN`），不修改 P1 | 兼容 |
| P1 v1 流式范围 | v1 不要求流式 ToolCall；非流式路径已定义 | 兼容 |
| P1 测试矩阵/风险登记 | 不改动 | 兼容 |

结论：设计层未发现第二套幂等、审批、Claim、文件写入或恢复机制；P1 冻结契约未被修改。

## 18. 修订记录

| 版本 | 日期 | 变更 |
|---|---|---|
| v2 | 2026-11-17 | 十项决定、六项契约补充、五项落库前细节；草案提交 `25882e7` |
| v2.1 | 2026-11-17 | 关闭 B-01～B-06；处理 C-01～C-08；新增 P2-C-27～40；保持 P1 冻结契约不变 |
| v2.2 | 2026-11-17 | 关闭 R-01～R-05；处理 R-06～R-11；新增 P2-C-41～50；补代理/连接绑定、崩溃恢复、熔断口径；保持 P1 冻结契约不变 |
| v2.3 | 2026-11-17 | 关闭 Q-01～Q-02；处理 Q-03～Q-06；新增 P2-C-51～56；明确熔断计数/并发与 generation fencing、Provider Turn 发送顺序/中间态/命名、tool_calls=null 语义；保持 P1 冻结契约不变 |
| v2.3.1 | 2026-11-17 | 最终文字修订：max_tokens 与缺失/`[]`/`null`/非空 tool_calls 区分；OpenAI-compatible message.role 必须 assistant；P2-C-28 同步更新；不冻结 |
| v2.3.2 | 2026-11-17 | 最终收口：half-open 探测原子资格/租约/释放；多 ToolCall 接收事务原子性；provider_options 白名单；Retry-After 时钟异常判定；全量追溯矩阵；不冻结 |
| v2.3.3 | 2026-11-17 | 最终复核补强：租约到期取消在途探测；toolcalls_persisted 与接收记录同事务且为唯一规范路径；v1 provider_options deny-all；墙钟/单调时钟差值检测且不证明 UTC 绝对准确；prepared→requested CAS 由原工作者或接管恢复者中的唯一胜出者一次性发送；不冻结 |

v2 的十项决定与六项补充保留在 §11；v2.1 的阻断关闭与澄清决策见 §14/§15；v2.2 的 R 项关闭见 §19；v2.3 的 Q 项关闭见 §20，未删除原决策依据。

本轮修订只关闭设计歧义，不证明运行能力；P2 设计未冻结，Mock/静态验证与实现均未授权。

## 19. R-01～R-11 关闭矩阵

> 全量追溯见 §23。

| ID | 原问题 | 设计决策 | 正文位置 | 验证用例 | 关闭 | 影响 P1 |
|---|---|---|---|---|---|---|
| R-01 | 空白原生 ID 被当作缺失 | 仅字段不存在/null/零长度使用 local；非空（含空白）按原始 UTF-8 无损编码；无效 Unicode 失败；Provider 无效空白 ID 由其 Adapter 拒绝 | §3.5 | P2-C-41 | 是 | 否 |
| R-02 | Locality 未覆盖代理与连接绑定 | 禁止环境/显式代理；DNS 全量 loopback；固定目标地址；Socket Peer 校验；连接池复用保留证据；TLS 验证；无法证明直连即拒绝 | §6.2、§6.2.1 | P2-C-42、P2-C-43 | 是 | 否 |
| R-03 | Circuit Breaker 统计与隔离不明 | 按逻辑请求计数；重试后仍失败才计一次；认证/参数/协议不计；隔离键 provider+endpoint+protocol；并发不重复结算；open 返回 `PROVIDER_CIRCUIT_OPEN` | §8.1、§8.4 | P2-C-44、P2-C-45、P2-C-51、P2-C-52 | 是 | 否 |
| R-04 | 崩溃后的 Provider Turn 恢复缺失 | 定义 prepared/requested/response_received/response_persisted/toolcalls_persisted/unknown；响应未知不得自动新 turn 或重放；ToolCall 已持久化按 P1 | §8.5 | P2-C-46、P2-C-53～56 | 是 | 否 |
| R-05 | Adapter 可能越权裁决重复 ID | Adapter 只报告重复原生 ID；Kernel 解析 Schema、校验参数、计算 hash 并在唯一约束事务内裁决 | §3.5、§9 | P2-C-47 | 是 | 否 |
| R-06 | `provider_options` 边界不清 | 禁止覆盖 Endpoint/代理/认证/Locality/Retry/Deadline/TLS/Schema/审批；只影响模型生成 | §3.2.1 | P2-C-49 | 是 | 否 |
| R-07 | ProviderError.code 可为原始码 | `code` 必须是 Kernel 标准码；原始码仅放 `provider_code`，只用于诊断 | §3.3.2 | P2-C-50 | 是 | 否 |
| R-08 | Retry-After 解析不完整 | 支持 delta-seconds/HTTP-date；非法/负数/过期不重试；等待受 10 秒与总 deadline 双重限制；不截短提前请求 | §8.2 | P2-C-48 | 是 | 否 |
| R-09 | `max_tokens` 可能交付完整 ToolCall | 非空 tool_calls → `TOOL_CALL_INCOMPLETE`；缺失/`[]` 按无调用并允许文本 partial；`null` → `PROVIDER_PROTOCOL_ERROR`；结构完整也不放行 | §7.4 | P2-C-28 | 是 | 否 |
| R-10 | 单 choice 结构校验不完整 | `choices` 长度必须为 1；唯一元素结构、message、finish_reason 全部校验；不得跳过 | §5.3 | P2-C-28 | 是 | 否 |
| R-11 | Capability Snapshot 追溯不足 | 保存 Provider/Model Profile 与能力声明的 version+digest，不仅保存可变 Profile ID | §4.3 | P2-C-24 | 是 | 否 |

关闭标准：有明确决策、正文位置、验证用例、无 P1 冻结契约变更。运行验证不属于关闭条件。

当前：**R-01～R-05 5/5 设计层关闭；R-06～R-11 6/6 已决策。**

## 20. Q-01～Q-06 关闭矩阵

> R-01～R-11 矩阵见 §19；全量追溯见 §23。

| ID | 原问题 | 设计决策 | 正文位置 | 验证用例 | 关闭 | 影响 P1 |
|---|---|---|---|---|---|---|
| Q-01 | closed 成功清空窗口与 60 秒滑动窗口语义冲突；并发/迟到结果未定义 | 区分 closed/half-open 计数清零；closed 成功不清空窗口；half-open 成功才清零；按逻辑请求结算一次；请求发起记录 generation，状态转换递增，仅匹配 generation 可结算；过期结果不污染新状态；半开仅一个有效探测 | §8.4 | P2-C-51、P2-C-52 | 是 | 否 |
| Q-02 | `requested` 是否代表已发送不明确；旧末状态命名与 C3.1 Receipt 混淆 | 严格顺序 prepared→requested→网络；prepared→requested 用持久化 CAS，唯一胜出者（原工作者或接管 prepared 的恢复工作者）获一次性发送资格；CAS 失败者不得发送或换新身份；记录进入 requested 后恢复者不得再取得资格或发送；requested 无法证明未发送即 `unknown`；response_persisted 表示可靠落盘；中间链路从持久化响应继续；统一为 `toolcalls_persisted`，不表示 Claim/Handler/C3.1 | §8.5 | P2-C-53～56 | 是 | 否 |
| Q-03 | 代理审计可能记录认证信息 | 只记录代理是否启用/类型/是否拒绝；不记录含 userinfo/Token 的 URL | §6.2.1 | P2-C-42 | 是 | 否 |
| Q-04 | `provider_options` 字段覆盖/合并优先级未明确 | 禁止覆盖 model/messages/tools/stream/n/tool_choice 等 Kernel 字段；冲突拒绝或白名单；禁止静默覆盖 | §3.2.1 | P2-C-49 | 是 | 否 |
| Q-05 | Retry-After HTTP-date 时钟基准未明确 | 以本机 UTC 当前时间计算；时钟异常安全失败；等待仍受 10 秒与总 deadline 限制 | §8.2 | P2-C-48 | 是 | 否 |
| Q-06 | OpenAI 单 choice 必需字段与 null/空语义未明确 | `message.role` 必须 assistant；content=null 按空文本；tool_calls 缺失/空在无调用语义下等价；tool_calls=null 协议错误；tool_use 时缺失/null/空均拒绝；每项校验 type/function.name/arguments | §5.3 | P2-C-28 | 是 | 否 |

关闭标准：有明确决策、正文位置、验证用例、无 P1 冻结契约变更。运行验证不属于关闭条件。

当前：**Q-01～Q-02 2/2 设计层关闭；Q-03～Q-06 4/4 已决策。**

## 21. v2.3.1 最终文字修订

| ID | 原问题 | 设计决策 | 正文位置 | 验证用例 | 关闭 | 影响 P1 |
|---|---|---|---|---|---|---|
| F-01 | §7.4 `max_tokens` 下“存在 tool_calls”无法区分缺失/`[]`/`null`/非空数组 | 缺失或 `[]` 按无 ToolCall，允许文本 partial；`null` → `PROVIDER_PROTOCOL_ERROR`；非空数组 → `TOOL_CALL_INCOMPLETE`，结构完整也不放行 | §7.4 | P2-C-28 | 是 | 否 |
| F-02 | §5.3 只校验 `message.role` 类型，未校验具体角色 | v1 OpenAI-compatible 要求 `message.role === "assistant"`；其他角色 → `PROVIDER_PROTOCOL_ERROR`，不得转换为 Kernel ModelTurn | §5.3 | P2-C-28 | 是 | 否 |

关闭标准：有明确决策、正文位置、验证用例、无 P1 冻结契约变更。运行验证不属于关闭条件。

当前：**F-01～F-02 2/2 设计层关闭。**

## 22. G-01～G-04 最终收口矩阵

| ID | 原问题 | 设计决策 | 正文位置 | 验证用例 | 关闭 | 影响 P1 |
|---|---|---|---|---|---|---|
| G-01 | half-open 探测资格未定义原子获取/异常释放 | 持久化原子 compare-and-set 获取探测租约；唯一 probe_token/generation；租约到期取消在途探测，取消失败也不接受结果；释放/进入 open/冷却起点同事务；过期结果只审计 | §8.4 | P2-C-52 | 是 | 否 |
| G-02 | 一次响应多 ToolCall 的持久化原子性未定义 | 全部有效 ToolCall 与 `toolcalls_persisted` 状态标记在同一 P1 事务提交；这是唯一规范路径；任一失败整体回滚；部分持久化视为违规；替代协议需单独设计评审 | §8.5 | P2-C-56 | 是 | 否 |
| G-03 | `provider_options` 缺少白名单/分类 | v1 默认 deny-all；Adapter 白名单需契约评审后启用；只允许采样/生成控制；未知/冲突键拒绝；新增字段需契约版本升级 | §3.2.1 | P2-C-49 | 是 | 否 |
| G-04 | Retry-After 时钟异常判定不明确 | 用墙钟与单调时钟差值检测 >5 分钟跳变；仅检测 HTTP-date 处理期间跳变，不证明 UTC 绝对准确；单调时钟不可用/测量异常安全失败；delta-seconds 不受影响；过期是有意不重试 | §8.2 | P2-C-48 | 是 | 否 |

关闭标准：有明确决策、正文位置、验证用例、无 P1 冻结契约变更。运行验证不属于关闭条件。

当前：**G-01～G-04 4/4 设计层关闭。**

## 23. 全量追溯矩阵

### 23.1 问题关闭汇总

| 组 | 数量 | 状态 | 位置 |
|---|---:|---|---|
| B-01～B-06 | 6/6 | 设计关闭 | §14 |
| C-01～C-08 | 8/8 | 设计决策 | §15 |
| R-01～R-05 | 5/5 | 设计关闭 | §19 |
| R-06～R-11 | 6/6 | 设计决策 | §19 |
| Q-01～Q-02 | 2/2 | 设计关闭 | §20 |
| Q-03～Q-06 | 4/4 | 设计决策 | §20 |
| F-01～F-02 | 2/2 | 设计关闭 | §21 |
| G-01～G-04 | 4/4 | 设计关闭 | §22 |
| P2-C-01～P2-C-56 | 56 | 已定义，未执行 | §10 |

### 23.2 R-01～R-11 逐项追溯

| ID | 状态 | 正文位置 | 验证用例 | 运行验证 |
|---|---|---|---|---|
| R-01 | 设计关闭 | §3.5 | P2-C-41 | 未执行 |
| R-02 | 设计关闭 | §6.2、§6.2.1 | P2-C-42、P2-C-43 | 未执行 |
| R-03 | 设计关闭 | §8.1、§8.4 | P2-C-44、P2-C-45、P2-C-51、P2-C-52 | 未执行 |
| R-04 | 设计关闭 | §8.5 | P2-C-46、P2-C-53～56 | 未执行 |
| R-05 | 设计关闭 | §3.5、§9 | P2-C-47 | 未执行 |
| R-06 | 设计决策 | §3.2.1 | P2-C-49 | 未执行 |
| R-07 | 设计决策 | §3.3.2 | P2-C-50 | 未执行 |
| R-08 | 设计决策 | §8.2 | P2-C-48 | 未执行 |
| R-09 | 设计决策 | §7.4 | P2-C-28 | 未执行 |
| R-10 | 设计决策 | §5.3 | P2-C-28 | 未执行 |
| R-11 | 设计决策 | §4.3 | P2-C-24 | 未执行 |

### 23.3 P2-C-41～P2-C-56 追溯

| 用例 | 来源问题 | 状态 |
|---|---|---|
| P2-C-41 | R-01 | 已定义，未执行 |
| P2-C-42 | R-02、Q-03 | 已定义，未执行 |
| P2-C-43 | R-02 | 已定义，未执行 |
| P2-C-44 | R-03 | 已定义，未执行 |
| P2-C-45 | R-03 | 已定义，未执行 |
| P2-C-46 | R-04 | 已定义，未执行 |
| P2-C-47 | R-05 | 已定义，未执行 |
| P2-C-48 | R-08、Q-05、G-04 | 已定义，未执行 |
| P2-C-49 | R-06、Q-04、G-03 | 已定义，未执行 |
| P2-C-50 | R-07 | 已定义，未执行 |
| P2-C-51 | Q-01 | 已定义，未执行 |
| P2-C-52 | Q-01、G-01 | 已定义，未执行 |
| P2-C-53 | Q-02 | 已定义，未执行 |
| P2-C-54 | Q-02 | 已定义，未执行 |
| P2-C-55 | Q-02 | 已定义，未执行 |
| P2-C-56 | Q-02、G-02 | 已定义，未执行 |

P2-C-01～P2-C-40 的来源与覆盖见 §10、§14、§15、§19；状态同为“已定义，未执行”。

- CAS 发送资格修订：R-04 → P2-C-53、P2-C-54；正文 §8.5；状态：设计关闭，未执行。

**本矩阵只证明设计追溯完整，不证明任何运行能力。**
