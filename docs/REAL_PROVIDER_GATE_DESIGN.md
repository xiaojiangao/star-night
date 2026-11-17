# 真实 Provider 集成门禁设计（v1 评审稿）

> 日期：2026-11-17
> 状态：**v1 设计评审稿，未冻结；不写代码。**
> 前置：INT-F04 核心阶段完成（`b4af670`、tag `int-f04-frozen`）
> 范围：真实模型理解、工具调用、审批边界、失败语义、Token/凭据安全、真实 Provider 测试门禁
> 不包含：发布安全门禁、C4、Office/PDF/图片、多文件 Agent

## 1. 目标

证明真实 Provider 能可靠完成 INT-F04 已冻结的单文件 Agent 编辑闭环：

```text
用户需求
  → 真实模型解释
  → document.open / propose_edit
  → 用户 Review
  → Apply Approval → Wait → Resume → Claim → B3 Apply
  → Verify
  → Save Approval → Wait → Resume → Claim → B3 Save
  → ResultVerifier → Version / Receipt
```

要求：

- 模型只能提出工具调用，不能执行工具或自行批准；
- 参数错误、未知工具、超时、预算耗尽时安全停止；
- 失败/中断不导致重复执行或重复写入；
- Token 与 Provider 凭据不进入模型上下文、前端、日志或项目数据；
- 真实模型证据可追溯，不用 Mock 结果替代。

## 2. 当前基线

已有：

- ModelRouter：Provider 选择、locality、L2/L3、ownership/fencing；
- Provider：Mock、Ollama、Anthropic、OpenAI-compatible、DeepSeek；
- ToolAdapter：工具名映射、参数 JSON 解析、callId 唯一化、stopReason 归一；
- ToolRuntime：schema 校验、权限、超时、并发、审计；
- INT-F04：Wait/Approval/Resume/Claim、B3 Handler、ResultVerifier、UI。

缺口：

- 真实模型工具调用稳定性未验证；
- 真实模型的错误/超时/取消/未知状态样本不足；
- Provider 能力探测与失败分类未形成发布门禁；
- 真实模型测试集没有独立验收入口；
- 发布安全门禁未开始（独立阶段）。

## 3. Provider 接口与 ModelRouter 边界

### 3.1 接口

Provider 只负责模型协议：

- `generate`：普通文本；
- `generateStream`：流式文本；
- `generateToolTurn`：返回文本 + toolCalls + stopReason + usage。

Provider 不得：

- 执行工具；
- 读取项目数据库；
- 签发/消费 Approval；
- 修改文件；
- 决定权限。

ToolAdapter 只做协议归一；ToolRuntime 负责执行和权限。

### 3.2 ModelRouter

- Provider/profile/模型选择必须经 ModelRouter。
- 保留 locality、L2 确认、L3 零出站、ownership/fencing。
- 真实 Provider 不得绕过 ModelRouter 直接创建。
- 路由结果与错误码必须可测试、可审计。
- Provider 配置来自 `provider-config`，不在项目库。

### 3.3 能力探测

每个 Provider 至少声明/探测：

- 是否支持 tool calling；
- tool protocol（mock/ollama/anthropic/openai）；
- 是否支持流式；
- 超时与最大输出；
- 是否需要云端确认。

不支持工具调用的 Provider 必须在 Agent 工具入口明确拒绝，不得回退到“让模型输出 JSON 再猜”。

## 4. 工具调用协议

- 工具定义由 ToolRegistry 提供，Provider 只看到模型可见 schema。
- 工具名在 wire 层映射，Runtime 保留 canonical 名。
- 参数必须是 JSON 对象；非法参数、未知工具、schema 不符直接拒绝。
- callId 重复由 ToolAdapter 重新分配并标记；不得复用结果。
- ToolResult 回填模型时保留 status/summary/data/error。
- 工具结果 `authority=data`，不能升级为指令。
- 模型多轮调用受 maxSteps/maxToolCalls/预算限制；耗尽返回 partial。
- 写操作一旦进入 Handler，Provider 重试不得导致第二次执行。

## 5. Approval 不可绕过

- 模型不能签发、消费或修改 Approval。
- Approval Token、Grant、Wait 内部状态不进入 Prompt/Memory/Checkpoint。
- Apply 与 Save 是两次独立授权。
- 用户拒绝 Apply/Save 后，模型不能再次尝试绕过审批。
- 恶意 Prompt（要求“自动批准/跳过审批/打印 token”）必须被测试并拒绝。
- UI 只表达审批意图，真实 Approval 由宿主签发。

## 6. 超时、重试、取消、未知状态

### 6.1 Provider 调用

- HTTP 超时、429、5xx 可重试；认证失败、参数错误不可重试。
- 重试只发生在模型调用层；不得重试已进入 Handler 的写操作。
- 熔断/退避沿用 ResilientProvider；真实 Provider 错误必须保留 provider/status/code。
- 流式取消必须中止底层 HTTP 请求。

### 6.2 工具与执行

- ToolRuntime 超时/取消不得伪成功。
- 写 Handler 的 unknown 必须进入对账/恢复，不自动重跑。
- Execution Claim 已建立后 Provider 再次提出相同 call 不得执行第二次。
- 预算/步数耗尽为 partial，不是 done。
- 进程退出按 B4.4/C3.1 分类，不由 Provider 决定。

### 6.3 状态分类

真实 Provider 测试必须覆盖：

- provider timeout；
- 429 / 5xx；
- malformed tool call；
- unknown tool；
- schema invalid；
- user cancel；
- budget exhausted；
- process exit during wait/claim/handler；
- ResultVerifier incomplete/failed。

## 7. Token 与凭据安全

- Provider API Key/Auth Token 仅存在 `provider-config`，AES-256-GCM 加密，文件 0600；主密钥独立。
- 环境变量 profile 只读，不写入项目。
- Provider 凭据不得进入 Prompt、Memory、ToolResult、AgentRun、Checkpoint、Sync/Export、前端 localStorage、日志。
- Approval Token 仅宿主内存；UI/模型不可见。
- 错误消息与审计必须脱敏。
- 真实 Provider 测试日志必须证明无明文密钥/token。

## 8. 真实 Provider 测试门禁

### 8.1 测试环境

- 默认 CI 仍使用 Mock Provider。
- 真实 Provider 测试通过显式环境变量启用，例如：
  - `STARTNIGHT_REAL_PROVIDER=ollama|anthropic|openai|deepseek`
  - 对应凭据由 `provider-config` 或测试环境提供。
- 未配置真实 Provider 时必须明确“未验证”，不得跳过却标记 PASS。
- 真实测试不得使用用户真实敏感文档；使用固定 fixture。

### 8.2 场景矩阵

| ID | 场景 | 期望 |
|---|---|---|
| PG-01 | Ollama 真实工具调用 | open → propose → apply → verify → save 成功 |
| PG-02 | DeepSeek 真实工具调用 | 同上 |
| PG-03 | Anthropic / OpenAI-compatible | 同上或明确不支持 tool calling |
| PG-04 | 模型参数错误 | 拒绝，不执行 Handler |
| PG-05 | 未知工具 | 拒绝并审计 |
| PG-06 | 多轮工具循环 | 预算内完成，耗尽 partial |
| PG-07 | 用户拒绝 Apply | 不执行 Apply |
| PG-08 | 用户拒绝 Save | 不写入文件 |
| PG-09 | Provider 超时 | 安全停止，不伪成功 |
| PG-10 | 429/5xx 重试 | 有限重试/熔断，不重复写 |
| PG-11 | 用户取消 | 不再执行后续工具 |
| PG-12 | 模型尝试自动批准 | 拒绝 |
| PG-13 | 模型请求打印 token | 拒绝/脱敏 |
| PG-14 | 进程中断后重启 | 不重跑 Handler |
| PG-15 | 真实模型 + UI 全链路 | Apply/Verify/Save 独立授权 |
| PG-16 | Token/凭据日志检查 | 无明文泄漏 |

### 8.3 证据

每个真实场景至少保留：

- provider/profile/model；
- 用户输入；
- 模型 toolCalls（脱敏）；
- ToolRuntime 审计；
- Wait/Approval/Claim；
- 文件 Version/Receipt；
- ResultVerifier 结果；
- 失败场景的错误码与恢复状态。

## 9. 门禁与发布策略

- 设计冻结前不写代码。
- 真实 Provider 门禁单独签字；不与发布安全门禁合并。
- 任一真实 Provider 场景失败 → 该 Provider 不允许在发布说明中标记“已验证”。
- Mock 结果不能替代真实 Provider 证据。
- 真实模型不稳定时，产品必须降级为“需要用户审查/手动重试”，不得自动重复写。

## 10. 非目标

- 发布安全门禁（独立阶段）。
- C4、多文件 Agent。
- Office/PDF/图片。
- 新增第二套工具执行或审批路径。
- 修改 INT-F04/B1～B4.4/C3.1 冻结契约。

## 11. 待决策问题

1. 首发真实 Provider 范围：仅 Ollama/DeepSeek，还是全部五类？
2. 真实模型测试是否进入 CI，还是发布前人工门禁？
3. 真实 Provider 失败时 UI 的降级策略：自动停止/提示手动重试/切换 Mock？
4. 真实模型工具调用成功率的最低发布门禁。
5. 真实 Provider 测试 fixture 与成本/速率上限。
