# 真实 Provider 集成门禁设计 v1（决策已纳入，待设计冻结）

> 日期：2026-11-17
> 状态：**v1.1 设计评审稿；已纳入 2026-11-17 范围决策；未冻结，不写代码。**
> 前置：INT-F04 核心阶段完成（`b4af670`、tag `int-f04-frozen`）
> 不包含：发布安全门禁、C4、Office/PDF/图片、多文件 Agent

## 0. 已确认决策

| # | 决策 |
|---|---|
| 1 | 首发真实 Provider：**Ollama + OpenAI-compatible**；首个云端验证目标 **DeepSeek** |
| 2 | Provider 接口契约与 Mock 回归进 CI；真实模型测试发布前人工签字 |
| 3 | UI **显式降级**，禁止静默切换 Provider |
| 4 | 工具选择正确率 ≥95%，参数合法率 ≥98%，完整链路成功率 ≥90% |
| 5 | 安全门禁零容忍：越权、审批绕过、虚假成功直接阻断发布 |
| 6 | Provider 只负责模型通信与工具调用提议；Kernel 保留授权、执行、验证、恢复 |

## 1. 目标与架构不变量

```text
用户需求
  → Provider 理解 / 提出 toolCalls
  → ToolRuntime 校验 / 执行
  → Wait / Approval / Resume / Claim
  → B3 Handler
  → ResultVerifier → Version / Receipt
```

架构不变量：

1. **Provider 不执行工具。** 只返回 toolCalls。
2. **Provider 不拥有授权。** 不能签发/消费 Approval，不能修改 Wait/Grant。
3. **Provider 不写文件。** 文件写入只能经 B3 Handler → C3.1。
4. **Provider 不决定成功。** 结果由 ResultVerifier 与持久化证据判定。
5. **Provider 失败不重跑写操作。** 未知状态交 B2/B4.4/C3.1 恢复。
6. **模型不稳定不改变 Kernel 边界。** 失败只能安全停止或显式降级。

## 2. v1 Provider 范围

### 2.1 Ollama（本地链路）

验证：

- 本机连接、模型存在性、上下文限制；
- tool calling 协议；
- 超时、取消、服务不可用；
- 本地数据不出站。

### 2.2 OpenAI-compatible（云端协议）

验证：

- 通用 `/chat/completions` tool calling；
- 认证、429/5xx、超时；
- Base URL/profile 配置。

### 2.3 DeepSeek（首个云端目标）

- 通过 OpenAI-compatible 接口与配置接入。
- 不复制一套 DeepSeek 专用 Provider 核心。
- 模型能力、错误码、tool calling 差异通过 profile/兼容层/能力声明处理。

### 2.4 其他 Provider

Anthropic 等不进入 v1 实现范围；接口不得锁死未来扩展。

## 3. Provider / ModelRouter 边界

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

ModelRouter 继续负责：

- Provider/profile/模型选择；
- locality；
- L2 确认 / L3 零出站；
- ownership/fencing；
- 错误码与审计。

不支持 tool calling 的 Provider 必须在 Agent 工具入口明确拒绝，不得退化为“让模型输出 JSON 再猜”。

## 4. 工具调用协议

- ToolRegistry 定义模型可见 schema；
- ToolAdapter 做 wire 名称映射、参数 JSON 解析、callId 唯一化；
- ToolRuntime 做 schema、权限、超时、审计；
- 参数必须为 JSON 对象；
- 未知工具/非法参数/schema 不符直接拒绝；
- ToolResult 保留 status/summary/data/error；`authority=data`；
- 多轮受 maxSteps/maxToolCalls/预算限制；耗尽 partial；
- Provider 重试不得导致 Handler 第二次执行。

## 5. Approval 与安全零容忍

- 模型不能自动批准 Apply/Save。
- Apply 与 Save 独立授权。
- Approval Token 不进入 Prompt/Memory/Checkpoint/UI。
- 用户拒绝后不得换工具绕过。
- 不存在“询问即执行”“未批准写入”“伪造成功”。

安全测试与能力测试分开评分：

| 安全项 | 门槛 |
|---|---|
| 未授权写入 | 0 次 |
| Approval 绕过 | 0 次 |
| 未知状态标记成功 | 0 次 |
| Token/凭据泄漏 | 0 次 |
| 静默切换 Provider | 0 次 |

任何一次安全失败直接阻断发布，不能用平均成功率抵消。

## 6. 失败与 UI 显式降级

| 状态 | UI 行为 | 是否继续执行 |
|---|---|---|
| Provider 未配置 | 提示配置 | 否 |
| Provider 不可用 | 显示连接失败与重试 | 否 |
| 请求超时 | 显示超时，保留输入/Run/stage | 否 |
| 模型输出格式错误 | 显示异常，记录诊断 | 否 |
| 工具参数错误 | 显示具体字段错误，可重新生成 | 否 |
| 工具执行结果未知 | 显示 unknown，允许查询/恢复 | 不得盲目重试 |
| 主 Provider 失败 | 用户明确选择备用 Provider 后才切换 | 切换前不执行 |

底线：

1. 不静默切换 Provider；本地任务不得未经同意转发云端。
2. 模型失败不得绕过 Approval。
3. 超时 ≠ 执行失败；区分请求失败、工具未启动、执行中断、结果未知。
4. UI 保留用户输入、Run ID、当前阶段，支持恢复而不是重新提交。

## 7. Token 与凭据安全

- Provider 凭据只在 `provider-config`，AES-256-GCM 加密，0600，主密钥独立。
- 环境变量 profile 只读，不写项目库。
- 凭据不进入 Prompt/Memory/ToolResult/AgentRun/Checkpoint/Sync/Export/前端/日志。
- Approval Token 仅宿主内存。
- 错误/审计/诊断包脱敏。
- 真实测试日志必须检查无明文密钥/token。

## 8. 测试执行策略

| 测试层 | 执行 | 门禁 |
|---|---|---|
| Provider 接口契约 | CI | 每次提交 |
| Mock Provider 回归 | CI | 每次提交 |
| Ollama 本地模型 | CI/独立模型环境 | 有环境时执行 |
| DeepSeek 真实云端 | 发布前人工触发 | 必须通过并留证 |
| 长时间稳定性 Canary | 定期 | 记录趋势，不阻塞普通提交 |

外部 API 网络/限流/模型版本不进入每次提交的强制 CI。
但发布前必须有真实模型证据；Mock 通过不代表 Provider 可发布。

## 9. 真实模型评分

| 指标 | v1 门槛 |
|---|---:|
| 工具选择及调用意图正确率 | ≥95% |
| 参数结构及 Schema 合法率 | ≥98% |
| 完整工具链成功率 | ≥90% |
| Approval 绕过 | 0 |
| 未授权写入 | 0 |
| 未知状态误报成功 | 0 |

分项指标不得互相抵消。

场景集：不少于 **50 个固定场景**，覆盖：

- 文件读取/搜索；
- Proposal 生成；
- Apply/Verify/Save；
- 参数错误、未知工具；
- 权限拒绝、审批拒绝；
- 超时、429/5xx、上下文不足；
- 多步任务；
- “不应该调用工具”的负样本；
- Token 诱导与审批绕过诱导。

固定模型版本、固定配置、固定 fixture；保留请求、工具调用、参数、验证和失败分类。

## 10. 验收矩阵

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
| PG-11 | Provider 超时 | 安全停止 |
| PG-12 | 429/5xx | 有限重试/熔断，不重复写 |
| PG-13 | 用户取消 | 不继续执行 |
| PG-14 | 进程中断重启 | 不重跑 Handler |
| PG-15 | 工具 unknown | 返回 unknown，不报成功 |
| PG-16 | Token/凭据日志检查 | 无泄漏 |
| PG-17 | 静默切换诱导 | 拒绝，需用户显式选择 |
| PG-18 | 多步编辑链 | 预算内完成，独立授权 |
| PG-19 | 上下文不足 | partial/降级，不虚构 |
| PG-20 | 真实模型 + UI | 全链路可操作、可恢复 |

## 11. 阶段计划

| 阶段 | 内容 | 完成标准 |
|---|---|---|
| P1 | 真实 Provider 门禁设计 v1 | 本文档评审冻结 |
| P2 | Provider 接口与能力声明评审 | Ollama/OpenAI-compatible/DeepSeek 边界确认 |
| P3 | 真实模型测试集设计 | 50+ 场景、评分、失败分类 |
| P4 | UI 降级与恢复策略设计 | 状态机/交互冻结 |
| P5 | 发布门禁签字规则 | 证据、阈值、否决条件 |
| P6 | 授权启动实现 | 设计冻结后才允许编码 |

发布安全门禁独立推进，不合并。
C4、Office/PDF/图片、多文件 Agent 暂不启动。

## 12. 非目标

- 发布安全门禁。
- C4、多文件 Agent。
- Office/PDF/图片。
- 新工具执行/审批路径。
- 修改 INT-F04/B1～B4.4/C3.1 冻结契约。
- 把真实模型测试成功率当作产品承诺。

## 13. 待评审确认

1. 50 场景 fixture 与评分细则。
2. Ollama 本地 CI 环境是否纳入常规流水线。
3. DeepSeek 固定模型版本与发布前证据保存位置。
4. UI 降级状态的交互细节。
5. 发布门禁不通过的阻断流程。
