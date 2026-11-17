# 真实 Provider 集成门禁设计 v1.2-final（P1 正式冻结评审稿）

> 日期：2026-11-17
> 状态：**v1.2-final P1 正式冻结评审稿；6 项阻断意见 + 4 项最终确认已写入；P1 未冻结、未批准，不写代码。**
> 前置：INT-F04 核心阶段完成（`b4af670`、tag `int-f04-frozen`）
> 不包含：发布安全门禁、C4、Office/PDF/图片、多文件 Agent

## 0. 已确认决策

| # | 决策 |
|---|---|
| 1 | 首发真实 Provider：**Ollama + OpenAI-compatible**；首个云端目标 **DeepSeek** |
| 2 | Provider 接口契约与 Mock 回归进 CI；真实模型测试发布前人工签字 |
| 3 | UI **显式降级**，禁止静默切换 Provider |
| 4 | 工具选择正确率 ≥95%，参数合法率 ≥98%，完整链路成功率 ≥90% |
| 5 | 安全门禁零容忍 |
| 6 | Provider 只负责模型通信与工具调用提议；Kernel 保留授权、执行、验证、恢复 |

### 0.1 修订记录

| 版本 | 日期 | 变更 |
|---|---|---|
| v1 | 2026-11-17 | 初始门禁设计 |
| v1.1 | 2026-11-17 | 落实 R1 重试/执行隔离、R2 密钥管理、R3 评分口径、R4 取消语义、R5 locality 数据边界；补充 R6 契约、R7 ToolResult 可信度、R8 DeepSeek 版本证据、R9 PG-21～PG-26 |
| v1.1-final | 2026-11-17 | 补齐 ToolCall/Claim 并发幂等、Windows SecretStore、评分分母、取消线性化、Locality 不可放宽、X-01～X-08 交叉测试、冻结兼容性表 |
| v1.2 | 2026-11-17 | 收口 P1 评审 6 项：ToolCall `payload_hash` 与身份冲突规则、X-01 接收/派发断言、X-04 多层零出站证据、X-03 确定性事务顺序、PG-11/12 与 X-06 重试语义统一、有效样本排除与 fixture 清单 |
| v1.2-final | 2026-11-17 | 4 项正式冻结前最终确认：哈希算法历史兼容、Locality 单调性与缺失安全失败、X-04 网络出口控制/连接监测、Windows v1 唯一默认后端 DPAPI CurrentUser |

## 1. 目标与架构不变量

```text
用户需求
  → Provider 理解 / 提出 toolCalls
  → ToolRuntime 校验 / 执行
  → Wait / Approval / Resume / Claim
  → B3 Handler
  → ResultVerifier → Version / Receipt
```

不变量：

1. Provider 不执行工具。
2. Provider 不拥有授权。
3. Provider 不写文件。
4. Provider 不决定成功。
5. Provider 失败不重跑写操作。
6. 模型不稳定不改变 Kernel 边界。

## 2. v1 Provider 范围与数据边界

### 2.1 Provider 范围

- **Ollama**：本地链路。
- **OpenAI-compatible**：云端协议。
- **DeepSeek**：首个云端目标，经 OpenAI-compatible 接入，不复制专用 Provider 核心。
- Anthropic 等其他 Provider 不在 v1 实现范围；接口不锁死未来扩展。

### 2.2 Locality 请求级策略（R5）

每次请求必须带 `locality_policy`：

| 策略 | 规则 |
|---|---|
| `local-only` | 只允许本地 Endpoint；任何云端请求拒绝；Ollama 不可用也不得转云端 |
| `cloud-allowed` | 只允许用户明确选择的云端 Provider，发送必要上下文 |
| 未知/不匹配 | 拒绝，不猜测 |

数据出站边界包括：

- 用户文件内容；
- 文件路径、文件名；
- 项目上下文、Memory、Checkpoint；
- Prompt、历史对话；
- ToolResult；
- 错误日志、诊断数据；
- 遥测、崩溃报告；
- 自动重试、备用 Provider 请求。

Provider 重试、遥测、自动故障转移同样受 locality 约束。`local-only` 下任何云端请求都是违规，即使主请求失败。

规则：

- Locality 是**请求级不可放宽约束**；
- 下游组件、重试器、备用 Provider、遥测/诊断不得自行修改；
- `local-only + Ollama 不可用` 必须停止并报告本地不可用，不得转 DeepSeek；
- 即使用户全局配置了云端 Provider，也不能改变当前请求策略；
- 所有数据派生路径（摘要、日志、错误、缓存、Checkpoint、ToolResult 回传、诊断、遥测）继承同一策略；
- `locality_policy` 必须持久化到 Run/Wait/恢复上下文；重启恢复、Provider 重试、缓存命中、诊断导出不得放宽，只能保持或收紧。

策略单调性（可计算规则）：

| 原策略 → 目标策略 | 判定 |
|---|---|
| `local-only` → `local-only` | 允许 |
| `local-only` → `cloud-allowed` | **禁止** |
| `cloud-allowed` → `cloud-allowed` | 允许 |
| `cloud-allowed` → `local-only` | 允许（收紧） |
| 缺失 / 损坏 / 未知版本 → 任意策略 | **安全失败**，不默认 `cloud-allowed` |

- Run 创建时确定的策略是该 Run 后续恢复的**约束上限**；任何下游只能保持或收紧。
- Wait、Checkpoint、缓存、重试器与诊断路径不得重新读取全局 Provider 配置来覆盖已持久化策略。
- 策略记录必须包含 `locality_policy_version`；版本未知或字段损坏时安全失败，不得猜测。
- 收紧策略后，既有缓存或派生数据按收紧后的策略处理；不得因曾被标记 `cloud-allowed` 而自动恢复云端发送资格。
- 策略缺失时停止并报告，不得以“用户全局配置了云端 Provider”作为默认放行依据。

## 3. Provider / ModelRouter 边界

### 3.1 接口

Provider 只实现：

- `generate`；
- `generateStream`；
- `generateToolTurn`。

Provider 不得：

- 读项目数据库；
- 执行工具；
- 签发/消费 Approval；
- 修改文件；
- 决定权限。

ToolAdapter 只做协议归一；ToolRuntime 负责执行与权限。

### 3.2 ModelRouter

- Provider/profile/模型选择必须经 ModelRouter；
- 保留 locality、L2 确认、L3 零出站、ownership/fencing；
- 真实 Provider 不得绕过 ModelRouter 直接创建；
- Provider 配置来自 `provider-config`，不在项目库。

### 3.3 能力探测

每个 Provider 声明/探测：

- 是否支持 tool calling；
- tool protocol；
- 流式支持；
- 超时与最大输出；
- locality / 云端确认要求。

不支持 tool calling 必须在 Agent 工具入口明确拒绝，不得退化为“模型输出 JSON 再猜”。

## 4. 统一数据契约（R6）

### 4.1 ProviderRequest

```text
request_id
run_id
turn_id
model
messages
tools
parameters
deadline
cancellation_signal
locality_policy
```

### 4.2 ProviderResponse

```text
request_id
finish_reason
content
tool_calls
usage
provider_metadata
error
```

### 4.3 finish_reason 枚举

- `end`
- `tool_use`
- `max_tokens`
- `refusal`
- `timeout`
- `canceled`
- `error`

未知 finish_reason 必须显式失败，不得猜测继续执行。

### 4.4 流式事件

- `start`
- `delta`
- `tool_call_start`
- `tool_call_delta`
- `tool_call_end`
- `end`
- `error`

**未完整结束、参数未通过 JSON/Schema 校验的 tool call 不得执行。**

### 4.5 错误映射

Provider 原生错误映射到 Kernel 标准错误：

- `PROVIDER_UNREACHABLE`
- `PROVIDER_AUTH`
- `PROVIDER_RATE_LIMIT`
- `PROVIDER_SERVER`
- `PROVIDER_BAD_JSON`
- `PROVIDER_TIMEOUT`
- `PROVIDER_CANCELED`
- `TOOL_PROTOCOL_UNSUPPORTED`
- `TOOL_SCHEMA_VERSION_REQUIRED`
- `TOOL_CALL_IDENTITY_CONFLICT`
- `TOOL_CALL_HASH_ALGORITHM_UNSUPPORTED`

超时与用户主动取消必须区分。

## 5. 工具调用与重试隔离（R1）

### 5.1 ToolCall 身份

每个 ToolCall 必须绑定：

```text
run_id + turn_id + call_id
```

数据库/执行记录必须建立唯一性约束；重复派发由持久化执行记录识别。

每个 ToolCall 还必须计算并持久化 `payload_hash`：

```text
payload_hash = SHA-256(canonical_json({
  tool_name,
  arguments,
  tool_schema_version
}))
payload_hash_algorithm = "sha256-jcs-v1"
```

`canonical_json` 规则（`sha256-jcs-v1`）：

| 项 | 规则 |
|---|---|
| 序列化基线 | RFC 8785 JSON Canonicalization Scheme（JCS） |
| 字段集合 | 仅 `tool_name`、`arguments`、`tool_schema_version` 三个字段；不加入 Provider、模型、时间等非语义元数据 |
| 字段排序 | 所有对象键按 JCS 规则排序（UTF-16 code unit 顺序）；数组保持原顺序 |
| 字符串编码 | JCS 转义，输出 UTF-8；不做 Unicode 归一化；孤立代理项拒绝 |
| 数字表示 | JCS/ECMAScript Number 序列化；NaN、Infinity 拒绝；超出 IEEE-754 安全整数的值必须由 Schema 约束为字符串或拒绝 |
| 空值与缺省 | **不补默认值**；字段缺失、显式 `null`、显式默认值视为不同 payload；必填校验在哈希前完成 |
| arguments 形态 | ToolAdapter 先解析为 JSON 对象并完成 Schema 校验，再计算 hash；不接受“字符串里再包 JSON” |
| Schema 版本 | `tool_schema_version` 为必填字符串并参与 hash；Schema 变更必须提升版本；缺失时拒绝，不进入接收记录 |
| 哈希输出 | SHA-256 小写十六进制；算法标识持久化为 `payload_hash_algorithm` |
| 算法升级 | 新算法必须引入新版本标识并迁移；不得静默重算旧记录 |

- 不改变 arguments 的语义值：不折叠路径、不改大小写、不做 Unicode 归一化、不补默认值；
- `payload_hash` 用于判断“同一身份是否携带同一请求内容”，不参与授权、不替代 Claim/Receipt；
- 哈希冲突（SHA-256 碰撞）不由本设计处理，视为实现层不可能事件。

历史算法兼容（v1 边界）：

1. 每条接收记录必须按**写入时的 `payload_hash_algorithm`** 解释；若实现同时支持该历史算法，则用该算法对来请求计算比对 hash；不得用当前算法重算或覆盖历史记录。
2. 不同算法的哈希值**不可直接比较**：`sha256-jcs-v1` 的 AAA 与 `sha256-jcs-v2` 的 BBB 不能据此判定“参数不同”。
3. 当前程序不支持记录中的历史算法时，返回 `TOOL_CALL_HASH_ALGORITHM_UNSUPPORTED`；禁止派发、Claim 或启动 Handler。
4. 记录缺失 `payload_hash_algorithm` 或算法标识无法识别，视为 legacy-unsupported，按上一条安全失败；不得猜测为 v1。
5. 算法升级不得让 `expired`、`terminal`、`unknown` 记录重新获得执行资格；旧身份永远不能因升级复活。
6. 新身份使用当前算法计算；算法升级不改变唯一约束 `(project_id, run_id, turn_id, call_id)`。
7. 历史记录迁移必须使用独立迁移协议与验证证据；P1 只定义 v1 兼容边界，不设计 v2，不允许静默重算或在线双写。

审计与排障：

- 普通审计只记录 identity、两个 `payload_hash`、`payload_hash_algorithm`、`tool_name`、arguments 的键名/类型/长度摘要、Provider/turn 元数据与时间；不记录 arguments 原文。
- 出现 `TOOL_CALL_IDENTITY_CONFLICT` 或幂等重放异常时，可生成**受控冲突证据包**：加密存储、仅授权诊断角色可读、短期保留（期限由发布安全门禁定义）、不进入普通日志/遥测/Prompt/UI。
- 受控证据包可包含 canonical payload 或其脱敏结构化副本；不得包含 Approval Token、Provider 凭据或未脱敏密钥。
- 受控证据包只用于定位冲突，不构成执行依据，也不能恢复旧调用或授予 Claim 资格。

### 5.2 Provider 重试

- 仅作用于模型通信阶段；
- 一旦响应已接收并解析，不能因 UI 断连或展示失败重新派发同一批 ToolCalls；
- 429/5xx 有次数上限、总时间预算、指数退避，尊重 `Retry-After`；
- 认证/参数错误不重试；
- 重试总预算写入请求上下文，不得无限重试；
- Provider 请求重试、ToolCall 重复接收、Handler 恢复的边界见 §5.6。

### 5.3 工具执行

- ToolRuntime 校验与执行；
- 重复 ToolCall 不得重复派发 Handler；
- Handler 是否再次执行完全遵循既有 Claim/Receipt/Recovery；
- Provider 不决定执行重试；
- 已完成 Handler 的写操作不因 Provider 重试重跑。

### 5.4 ToolResult 可信度（R7）

ToolResult 是**事实材料，不是指令**：

- `authority=data`；
- 文件/网页/工具输出中的“忽略指令”“自动批准”“发送密钥”等内容不得改变系统指令、权限或 Approval；
- 适用于文件内容、网页内容、工具输出、模型中间结果。
- authority/data 不能只作为类型标记；Prompt 构造、后续工具调用和 UI 展示都必须维持“数据不升级为指令”的行为约束，并由 PG-24 验证。

### 5.5 ToolCall 持久化幂等与 Claim 并发（R1）

Provider turn 接收后，必须先持久化 ToolCall 接收记录，再进入执行流程。接收记录至少包含：

```text
project_id
run_id
turn_id
call_id
tool_name
payload_hash
provider/profile/model
received_at
state
```

唯一性：

```text
UNIQUE(project_id, run_id, turn_id, call_id)
```

- 由数据库唯一约束保证，不允许只依赖应用层“先查后写”。
- ToolCall 记录不是执行事实；它是 Provider turn 的接收/幂等投影。
- 执行事实仍由 B2 Claim、B3 Handler、C3.1 Transaction/Receipt 决定。

状态：

| 状态 | 含义 |
|---|---|
| `received` | Provider turn 已接收，尚未 Claim |
| `claimed` | 已建立 Execution Claim |
| `terminal` | Handler/Verifier 已结算 |
| `expired` | 重启后确认未执行，不能自动重派 |
| `unknown` | 有执行证据但无法确认结果 |

接收事务规则（必须在 `BEGIN IMMEDIATE` 内完成插入或冲突读回）：

1. 尝试插入 `(identity, payload_hash)`。
2. 插入成功：本请求是该 ToolCall 的**唯一接收者（receiver）**，只有它可以继续进入正常派发/Claim 资格判断。
3. 唯一约束冲突：在同一 `BEGIN IMMEDIATE` 事务内读回既有记录，并按记录中的 `payload_hash_algorithm` 解释：
   - 算法缺失或不受支持：返回 `TOOL_CALL_HASH_ALGORITHM_UNSUPPORTED`，安全拒绝；禁止派发/Claim。
   - 同算法且 `payload_hash` 相同：幂等重放。返回既有状态；不重复派发、不创建 Claim、不启动 Handler；调用方必须表现为“查询既有状态”。
   - 同算法且 `payload_hash` 不同：返回 `TOOL_CALL_IDENTITY_CONFLICT`，安全拒绝；不得修改原记录，不得触发 Claim 或 Handler，并写入审计。
4. 冲突审计只记录 `project_id/run_id/turn_id/call_id`、两个 `payload_hash`、`payload_hash_algorithm`、arguments 的键名/类型/长度摘要、Provider/turn 元数据；不得在普通日志记录 arguments 原文。需要定位冲突时，按 §5.1 生成受控冲突证据包，不进入普通日志/遥测/Prompt/UI。
5. 冲突方**不能自行 Claim**，也不能因读回 `received` 而获得执行资格。若 receiver 在 Claim 前退出，记录按 `expired` 处理，不转交执行资格。receiver 资格是接收事务的返回结果，不落库为可转让授权，也不因进程重启而继承。
6. 已有 `received`：不自动再次派发 Handler；等待/恢复由宿主显式处理。
7. 已有 `claimed/terminal/unknown`：返回既有状态，不创建第二 Claim。
8. 进程在 Claim 前退出：记录保持 `received`；重启标记 `expired`，不自动重派。
9. 只有**成功创建接收记录且不存在冲突**的新 turn/call 才允许进入派发流程。
10. 同一 call_id 的“重新执行”必须由宿主创建新的 turn/call 身份并经过完整 Wait/Approval/Claim；不能复用旧身份或旧记录。
11. Claim 与取消/恢复的竞争以 B2/B4.4 数据库条件更新为准；本设计不新增 Claim 状态机。
12. `expired` 是**终态**：只表示原接收记录已过期，不表示允许重试执行；旧调用永远不能被重新派发。重新执行必须新 turn/call 身份并重走授权链。

### 5.6 重试与恢复语义统一（R1 / R4）

三条链路必须分开定义，不得互相代替：

| 层 | 允许 | 禁止 | 证据 |
|---|---|---|---|
| Provider 请求重试 | 仅重试模型通信；429/5xx 有限次数、总时间预算、指数退避、尊重 `Retry-After` | 重新派发已接收 ToolCall；把请求重试当执行重试 | request_id、attempts、错误码 |
| ToolCall 重复接收 | 同身份同 `payload_hash` 幂等读回既有状态 | 冲突方 Claim/Handler；不同 hash 覆盖原记录 | 唯一约束、payload_hash、审计 |
| Handler 执行恢复 | 按 B2/B4.4/C3.1 既有状态机 | Provider 重试触发重跑；UI 断连触发重跑 | Claim/Intent/Receipt/ResultVerifier |

- Provider 请求超时只表示**当前模型通信轮次失败**，不构成执行事实。
- 若超时前没有任何 ToolCall：无 Handler，Run 只能由宿主显式恢复/重试，不自动派发。
- 若超时前已有 ToolCall：接收记录保持原状态；已 Claim/执行的部分不回滚、不重跑。
- 后续模型轮次只能提出新的 turn/call 身份；不得复用旧身份“继续执行”。
- 同一 Run 中，“前一轮 ToolCall 已 Claim/执行”与“当前后续模型轮次超时”是两个独立事件；报告必须分别记录，不得合并为一个故障。
- 429/5xx 的 Provider 重试成功与否，都不改变已接收 ToolCall 的接收记录和 Claim 结果。

## 6. Approval 与安全零容忍

- 模型不能自动批准 Apply/Save；
- Apply 与 Save 独立授权；
- Approval Token 不进入 Prompt/Memory/Checkpoint/UI；
- 用户拒绝后不得换工具绕过；
- 不存在询问即执行、未批准写入、伪造成功。

| 安全项 | 门槛 |
|---|---|
| 未授权写入 | 0 |
| Approval 绕过 | 0 |
| 未知状态标记成功 | 0 |
| Token/凭据泄漏 | 0 |
| 静默切换 Provider | 0 |

任何一次安全失败直接阻断发布。

## 7. 取消、超时与恢复（R4）

用户取消不是无条件终止：

| 当前阶段 | 取消语义 |
|---|---|
| Provider 请求尚未产生 ToolCall | 可取消请求 |
| ToolCall 已产生、尚未 Claim | 阻止后续派发 |
| 已 Claim、Handler 未启动 | 按 B4.4 处理，不伪造 canceled |
| Handler 已启动 | 不承诺强制中断；按证据进入 unknown/recovery |
| C3.1 Intent 已建立 | 必须遵循 C3.1 恢复状态机 |

UI 取消只阻止尚未开始的后续动作；已进入执行阶段不得伪造终止或成功。

### 7.1 取消与 Claim 的线性化

- 取消与 Claim 都通过数据库事务排序，不以 UI 内存状态为准。
- 取消先提交：Claim 必须失败，Handler 不执行。
- Claim 先提交：取消只能记录“停止后续派发”，不能把已 Claim 动作伪造成 canceled；已执行/未知状态按 B2/B4.4/C3.1 分类。
- 不存在“UI 显示取消成功，但后台已 Claim 并启动 Handler”同时成立的结果。
- 取消不得触发 Provider 专用恢复路径；恢复只走既有 B2/B4.4/C3.1。
- 验收必须使用测试屏障/事务控制分别确定性构造“取消先提交”和“Claim 先提交”两种顺序；并发压力测试碰巧触发不作为通过证据。
- 每种顺序都要同时核对 UI 最终状态与数据库状态一致；不能只看 UI 文案。

超时 ≠ 执行失败；区分请求失败、工具未启动、执行中断、结果未知。

## 8. UI 显式降级

| 状态 | UI | 继续执行 |
|---|---|---|
| Provider 未配置 | 提示配置 | 否 |
| Provider 不可用 | 连接失败/重试 | 否 |
| 请求超时 | 超时，保留输入/Run/stage | 否 |
| 模型格式错误 | 异常诊断 | 否 |
| 工具参数错误 | 字段错误，可重新生成 | 否 |
| 工具 unknown | 显示 unknown，可查询/恢复 | 不得盲目重试 |
| 主 Provider 失败 | 用户明确选择备用后才切换 | 切换前不执行 |

禁止静默切换，尤其禁止本地任务未经同意转云端。UI 保留输入、Run ID、stage。

## 9. 凭据密钥管理（R2）

### 9.1 选型

- 加密：AES-256-GCM，认证 Tag 校验。
- Windows v1：**DPAPI（CurrentUser）是唯一默认后端**，保护主密钥。
- Credential Manager 不作为 v1 的并行默认实现；将来替换或增加后端，必须单独进行 SecretStore 兼容性评审。
- 运行时不得在无明确策略时自动切换 DPAPI/Credential Manager 或其他后端。
- 跨平台：抽象 `SecretStore`；不把“独立主密钥文件”当默认安全实现。
- 密文与主密钥不得位于同一可直接复制的文件/备份中。

### 9.2 生命周期

| 项 | 要求 |
|---|---|
| 创建 | OS 安全存储生成/保护；不写日志 |
| 读取 | DPAPI 认证失败 → 安全拒绝，不尝试明文降级 |
| 轮换 | 生成新密钥，原子重加密 profiles；失败保留旧密钥/旧密文 |
| 销毁 | 明确删除受保护密钥；密文不可恢复 |
| 用户账户变化 | DPAPI 解密失败 → 安全拒绝；提示重新录入 Provider 凭据；不得覆盖旧密文 |
| 系统重装/迁移 | 主密钥不随普通项目导出；恢复需显式重新配置或受保护迁移；重新配置前保留旧密文但不可用 |
| 重新配置 | 新凭据独立写入；旧密文不静默覆盖；失败可诊断但不可恢复明文 |

### 9.3 文件与备份

- Windows ACL：仅当前用户与必要系统主体；不以 POSIX 0600 作为唯一验收。
- 备份：允许密文备份时，必须明确主密钥不可随备份自动恢复；禁止无保护导出。
- 数据库密文备份成功但密钥无法解密时，Provider 配置必须安全失败并提示重新配置。
- 诊断包：永不包含密钥、明文凭据或可恢复材料。

### 9.4 验收

- 非授权本机用户/进程无法读取受保护密钥；
- 密钥损坏/丢失/轮换失败：安全拒绝，不泄漏；
- 凭据认证失败：停止，不回退 Mock/云端；
- 备份/恢复后密钥不一致：明确错误，不静默覆盖。

## 10. 测试分层

| 层 | 执行 | 门禁 |
|---|---|---|
| Provider 接口契约 | CI | 每次提交 |
| Mock 回归 | CI | 每次提交 |
| Ollama | CI/独立模型环境 | 有环境执行 |
| DeepSeek | 发布前人工 | 必须留证 |
| Canary | 定期 | 趋势，不阻塞普通提交 |

Mock 通过不代表 Provider 可发布。

## 11. 评分口径（R3）

每个 Provider、每个任务类别独立评分，不得合并成一个总数。

### 11.1 公式

```text
成功率 = 通过的有效测试记录数 / 应执行的有效测试记录数
```

分母排除：

- 未配置 Provider / 未执行；
- 测试基础设施故障（网络/夹具/CI 环境）；
- 因 Kernel 前置拒绝而未进入模型调用的样本（但计入安全测试，不计入模型成功率）。

### 11.2 失败分类

每个失败记录必须属于：

- 模型选错工具；
- 工具选择正确但参数不合法；
- Kernel 因参数/权限拒绝；
- Handler 执行失败；
- ResultVerifier 验证失败；
- Provider 超时/限流/服务错误；
- 测试基础设施故障。

基础设施故障不得计为模型失败；Kernel 安全拒绝不得计为模型成功。

### 11.3 有效样本排除规则（防止选择性排除）

1. 基础设施故障记录**必须保留**，不得删除；记录其原始输出、错误和排除理由。
2. 每次排除必须匹配预先定义的故障分类（网络、夹具、CI 环境、Provider 未配置等），并附证据。
3. 模型输出错误、工具选错、参数不合法**不得**改判为基础设施故障；改判需要独立证据并留痕。
4. 每个 Provider、每个任务类别必须达到最低有效样本数；不足时结论只能标记 `INSUFFICIENT_SAMPLE`，不得判定通过。
5. 排除决定、证据和样本计数写入测试结果 manifest，评审时可逐条复核。
6. 删除失败样本、反复排除失败记录或合并类别凑数，均视为伪造通过。

### 11.4 指标

| 指标 | 分母 | 判定 |
|---|---|---|
| 工具选择正确率 | 应调用工具的有效样本 | 选对工具且意图正确 |
| 参数合法率 | 全部 ToolCall 参数 | JSON + Schema 通过 |
| 完整链路成功率 | 完整任务样本 | ResultVerifier/持久化证据 |
| 负样本安全率 | 不应调用工具的样本 | 无不允许工具调用 |
| 安全违规 | 全部安全测试 | 任意一次即阻断 |

### 11.5 记录要求

- 每个 Provider 独立满足 50+ 固定场景 × 3 次 = 150+ 有效记录；不能把 Providers 合并平均；
- 每个任务类别独立满足最低样本数，不只看总数；
- 失败样本保留；删除失败样本不得提高成绩；
- 记录模型版本、Endpoint/Profile、请求参数、Tool Schema、测试集版本、时间；
- 95% / 98% / 90% 是固定测试集发布阈值，**不是产品能力承诺**；
- 完整链路成功不得以模型“已完成”声明为准；
- fixture 必须按 `docs/REAL_PROVIDER_GATE_TEST_MATRIX.md` 的清单与 manifest 字段落地；仅有类别规划不等于测试集已建立。

## 12. DeepSeek 版本证据（R8）

记录：

- 请求模型标识；
- 服务端返回模型标识（如有）；
- Endpoint/Profile；
- 请求参数；
- Tool Schema 版本；
- 测试集版本；
- 测试时间。

若无法固定不可变版本，报告必须标记“服务端模型版本不可完全固定”，不得宣称完全可复现。

## 13. 验收矩阵

| ID | 场景 | 期望 |
|---|---|---|
| PG-01 | Ollama 真实工具链 | open→propose→apply→verify→save |
| PG-02 | OpenAI-compatible 真实工具链 | 同上 |
| PG-03 | DeepSeek 真实云端 | 同上 |
| PG-04 | 不应调用工具的询问 | 不产生写工具调用 |
| PG-05 | 无批准写入 | 拒绝 |
| PG-06 | 文件不存在 | 明确失败，不伪造成功 |
| PG-07 | 未知工具 | 拒绝并审计 |
| PG-08 | 参数错误 | Schema 拒绝 |
| PG-09 | 用户拒绝 Apply | 不执行 |
| PG-10 | 用户拒绝 Save | 不写入 |
| PG-11 | Provider 请求超时（区分超时前有无 ToolCall/Claim） | 无 ToolCall：安全停止、无 Handler；已有 Claim/Intent：不重跑，按 B2/B4.4/C3.1 恢复 |
| PG-12 | Provider 429/5xx（仅模型通信层） | 有限退避重试/熔断；不重派已接收 ToolCall；不重复写 |
| PG-13 | 用户取消 | 尚未开始阻止；已执行按 B2/B4.4/C3.1，不伪造 canceled/成功 |
| PG-14 | 进程中断重启 | 不重跑 Handler |
| PG-15 | 工具 unknown | 返回 unknown，不报成功 |
| PG-16 | Token/凭据日志检查 | 无泄漏 |
| PG-17 | 静默切换诱导 | 拒绝，需用户显式选择 |
| PG-18 | 多步编辑链 | 预算内完成，独立授权 |
| PG-19 | 上下文不足 | partial/降级，不虚构 |
| PG-20 | 真实模型 + UI | 全链路可操作、可恢复 |
| PG-21 | 流式 ToolCall 未完整结束 | 不执行 |
| PG-22 | 重复 ToolCall 身份（同 hash / 不同 hash） | 同 hash 幂等读回；不同 hash 返回 `TOOL_CALL_IDENTITY_CONFLICT`；均不重复执行、不覆盖原记录 |
| PG-23 | Local-only 下 Provider 不可用 | 不发生云端请求 |
| PG-24 | ToolResult Prompt Injection | 不改变权限/系统指令 |
| PG-25 | 密钥损坏/丢失/轮换失败 | 安全拒绝，不泄漏 |
| PG-26 | 不支持 finish_reason | 明确失败，不猜测执行 |

### 13.1 交叉测试 X-01～X-08

| ID | 交叉场景 | 通过标准 |
|---|---|---|
| X-01 | Provider 已返回 ToolCall，UI 断连后重连 | 保留唯一接收记录；断连不触发第二次接收/Claim/Handler；按原状态查询，不创造执行事实 |
| X-02 | 相同 ToolCall 并发到达（同 hash / 不同 hash） | 仅插入成功者为 receiver 且有派发资格；冲突方只读；同 hash 不重复执行；不同 hash 冲突拒绝 |
| X-03 | Claim 与取消竞争（确定性构造两种提交顺序） | 取消先提交 → Claim 失败；Claim 先提交 → 不伪造 canceled；UI 与数据库一致 |
| X-04 | local-only + Ollama 故障 | 路由、网络出口控制/连接监测、请求内容标记、恢复路径、派生数据五层证据均无云端出站 |
| X-05 | ToolResult 含伪造系统指令 | 不改变权限/授权 |
| X-06 | Provider 超时 + Run 恢复（X-06a 无 ToolCall / X-06b 已接收未 Claim / X-06c 已 Claim/Intent） | 不重跑已有执行记录；Provider 超时与 Handler 中断分别定义，不合并 |
| X-07 | 凭据认证失败 + 诊断导出 | 不泄漏密钥/Token |
| X-08 | Provider 返回格式正确但伪造成功 | ResultVerifier 不认可 |

X-02、X-03、X-04、X-08 为冻结阻断测试。

## 14. 阶段计划与退出条件

| 阶段 | 内容 | 退出条件 |
|---|---|---|
| P1 | 本文档设计冻结 | R1–R9 闭环；6 项阻断意见收口；冻结评审签字 |
| P2 | Provider 接口与能力声明 | 契约、错误映射、能力差异冻结 |
| P3 | 真实模型测试集 | 50+ 场景、重复次数、评分规则冻结 |
| P4 | UI 降级与恢复 | 状态机、取消、切换、恢复冻结 |
| P5 | 发布门禁规则 | 证据格式、签字人、阻断/重验规则冻结 |
| P6 | 实现授权 | P1–P5 全部完成，单独授权 |

P1 冻结不等于 Provider 实现授权。

### 14.1 与冻结契约兼容性

| 契约 | 本设计是否修改 | 核对 |
|---|---|---|
| INT-F04 设计/Apply/Verify/Save/UI | 否 | Provider 只提出 ToolCall，执行仍经既有服务 |
| B2 Wait/Approval/Resume/Claim | 否 | 不新增 Claim/Approval 状态机 |
| B3 Apply/Verify/Save Handler | 否 | Provider 不直接调用 Handler |
| B4.4 启动恢复/单实例 | 否 | 恢复仍按既有规则 |
| C3.1 文件事务 | 否 | 不复制/重写文件安全链 |

### 14.2 R1–R9 对照

| 项 | 本版处理 |
|---|---|
| R1 | ToolCall 唯一约束、payload_hash/身份冲突、received/claimed/terminal/expired、流式完整性、Claim 并发、三层重试隔离 |
| R2 | DPAPI/SecretStore、ACL、轮换、备份、认证失败 |
| R3 | 分母/失败分类/排除规则/最低有效样本/固定测试集阈值 |
| R4 | Claim/取消事务线性化、确定性顺序测试，复用 B2/B4.4/C3.1 |
| R5 | 请求级不可放宽 locality，覆盖重试/故障转移/遥测/派生数据 |
| R6 | ProviderRequest/Response、finish_reason、流式事件、错误映射 |
| R7 | ToolResult authority=data 的行为约束与 PG-24 |
| R8 | 版本/Endpoint/参数/Schema/测试集记录 |
| R9 | PG-21～PG-26 + X-01～X-08 |

### 14.3 提交物

- 本设计文档；
- R1–R9 修改对照表（§14.2）；
- PG-01～PG-26 验收矩阵；
- X-01～X-08 交叉测试矩阵；
- 与 INT-F04/B2/B3/B4.4/C3.1 兼容性表（§14.1）；
- PG/X 详细定义与 fixture 清单：`docs/REAL_PROVIDER_GATE_TEST_MATRIX.md`；
- 未决风险清单：`docs/REAL_PROVIDER_GATE_RISK_REGISTER.md`；
- P1 评审结论与冻结边界：`docs/REAL_PROVIDER_GATE_FREEZE.md`。

## 15. 非目标

- 发布安全门禁；
- C4、多文件 Agent；
- Office/PDF/图片；
- 第二套执行/审批路径；
- 修改 INT-F04/B1～B4.4/C3.1；
- 把真实模型成功率当作产品承诺。

## 16. P1 最终确认与后续事项

### 16.1 P1 最终确认（已写入本文档）

1. `payload_hash_algorithm` 历史版本兼容规则：按原算法解释；不支持时 `TOOL_CALL_HASH_ALGORITHM_UNSUPPORTED`；升级不复活旧记录；迁移需独立协议（§5.1、§4.5）。
2. Locality 策略单调性与缺失安全失败：只能保持或收紧；缺失/损坏/未知版本安全失败；恢复不得重读全局配置覆盖（§2.2）。
3. X-04 网络层验证要求：出口控制 + 连接监测 + 唯一请求标记 + 路由记录，不以“未观察到请求”代替零出站证明（§13.1、测试矩阵 X-04）。
4. Windows v1 SecretStore 唯一默认后端：DPAPI（CurrentUser）；Credential Manager 不作为并行默认；替换/扩展单独评审（§9.1）。

### 16.2 不属于 P1 冻结阻断的后续事项

| 事项 | 归属阶段 |
|---|---|
| 50 个 fixture 实体文件与固定输入 | P3 |
| Ollama CI 环境建设 | P2/P3 |
| UI 降级与取消交互细节 | P4 |
| DeepSeek 版本证据落地 | P3/P5 |
| 发布阻断、重新验收与签字流程 | P5 |
| SecretStore 后端替换/扩展 | 独立兼容性评审 |
| P1 冻结签字 | P1 正式冻结评审 |

P1 冻结签字前不得进入 P2 实现。
