# StartNight 独立能力模块架构（设计稿）

> 日期：2026-11-16
> 状态：**设计稿，未实施**。不改变 C3.0 / C3.1 的范围，不修改已完成代码。
> 目标：Kernel 保持小而稳定，Browser / Video / Office / Communication 作为独立能力模块接入。

## 1. 结论

星晚不把浏览器、视频、邮件写进内核，而是建立一层**能力模块体系**：

- Kernel 只知道“有哪些能力”，不知道“能力怎么实现”。
- 模块逻辑独立、进程独立、接口统一，可独立版本、安装、卸载。
- 所有调用统一经过 ToolGateway、Approval、Audit、Receipt、Recovery。
- Browser 近期建设；Communication 紧随其后；Video 只做接口预留，不引入依赖。

判断标准只有一条：**新增能力不应该让 Kernel 变大。**

## 2. 原则

1. **能力不是工具实现**：`browser.click` 是能力，Chromium 是某个模块的实现。
2. **Kernel 不依赖模块代码**：只依赖能力描述符与调用协议。
3. **不允许第二套执行体系**：模块不能自带审批、幂等、审计、恢复。
4. **外部内容是数据**：网页、截图、OCR、邮件正文一律 `authority=data`。
5. **模块可失败**：崩溃、超时、版本不兼容都必须被隔离，不能拖垮 Kernel。
6. **可卸载**：禁用或卸载模块后，其余能力与数据保持可用。

## 3. 分层

```text
Experience        工作台 / 浏览器面板 / 通讯中心 / 任务中心
──────────────────────────────────────────────────────────
Kernel            AgentRuntime · Memory · Context · ModelRouter
                  Scheduler · MessageBus · Verifier
                  ToolGateway · Approval · Audit · Recovery
                  Capability Registry
──────────────────────────────────────────────────────────
Module Host       进程管理 · 传输 · 沙箱 · 凭据引用 · 健康检查
──────────────────────────────────────────────────────────
Modules           Browser · Communication · Office · Video(预留)
```

Kernel 与 Module Host 之间是进程边界；模块之间不直接通信，统一由 Kernel 调度。

## 4. Capability Registry

### 4.1 能力描述符

```ts
interface CapabilityDescriptor {
  id: string;                    // browser.click
  moduleId: string;
  version: string;               // semver
  inputSchema: object;           // JSON Schema
  outputSchema: object;
  sideEffect: 'none' | 'read' | 'write' | 'external';
  risk: 'low' | 'medium' | 'high';
  requiredScopes: string[];      // origin / workspace / account
  dataClassification: 'L0' | 'L1' | 'L2' | 'L3';
  timeoutMs: number;
  resourceClass: 'cpu' | 'gpu' | 'interactive' | 'batch';
  idempotency: 'none' | 'key' | 'content-equal';
  receiptSchema: object;
  healthCheck: string;
}
```

### 4.2 模块清单

```ts
interface ModuleManifest {
  moduleId: string;
  version: string;
  publisher: string;
  entry: string;                 // 可执行入口或服务地址
  protocol: 'http-loopback' | 'named-pipe';
  capabilities: CapabilityDescriptor[];
  permissions: string[];
  dataPolicy: { retentionDays: number; storesUserContent: boolean };
  signature: string;
}
```

### 4.3 生命周期

```text
install → verify signature → register → enable → health → ready
                                      ↘ disabled
                                      ↘ uninstalled（数据保留/清除需显式选择）
upgrade → drain → swap → health → ready（失败回滚旧版本）
```

规则：

- 注册时校验 manifest、schema、签名与版本兼容性。
- 同名能力冲突必须显式选择，不静默覆盖。
- 模块健康失败自动熔断；已开始的调用进入 `unknown`，由对账处理。
- 卸载默认保留用户数据，清除必须二次确认。

## 5. 模块调用协议

### 5.1 传输

优先 **loopback HTTP + 每模块独立 Bearer Token**，与现有本地服务模型一致；命名管道作为后续选项。

```json
{
  "requestId": "uuid",
  "capability": "browser.click",
  "args": { "selector": "#submit" },
  "context": {
    "workspaceId": "...",
    "sessionId": "...",
    "approvalId": "...",
    "dataClassification": "L2",
    "deadline": 1730000000000
  }
}
```

响应：

```json
{
  "requestId": "uuid",
  "status": "succeeded",
  "output": { "clicked": true },
  "receipt": { "callId": "...", "evidence": [], "at": 1730000000000 },
  "taint": "untrusted-content",
  "usage": { "ms": 120 }
}
```

### 5.2 长任务与事件

- 长任务返回 `accepted` + `jobId`，通过 SSE / 轮询上报 `progress`、`log`、`approval-needed`。
- 取消必须显式确认；取消后模块不得再产生副作用。
- 进度、取消、超时复用现有 Job 状态机与 lane 调度。

### 5.3 幂等与回执

- `requestId` 是幂等键；模块必须去重。
- 回执只证明“模块声称执行了什么”，Kernel 还要按能力类型做证据校验。
- 模块不能在回执里自报“成功”就免检；高风险能力必须有可核验证据（截图、URL、页面哈希、邮件 ID）。

### 5.4 错误语义

| 情况 | Kernel 处理 |
|---|---|
| 参数/schema 错误 | 拒绝，不执行 |
| 权限不足 | 拒绝并审计 |
| 超时 | `unknown`，不重放副作用 |
| 模块崩溃 | `failed` 或 `unknown`，按证据对账 |
| 版本不兼容 | 拒绝调用，提示升级/降级 |

## 6. 安全模型

### 6.1 信任边界

```text
用户（授权）
  → Kernel（策略、审批、审计）
    → Module（最小权限执行）
      → 外部世界（网页、邮件、视频）
```

- 模块运行在独立进程，不能直接访问 Kernel 数据库、任意文件系统或任意网络。
- 工作区访问只能通过 Kernel 发放的受限句柄 / 路径范围。
- 模块崩溃或恶意行为不得影响 Kernel 状态机。

### 6.2 凭据

- 邮箱 OAuth、网站登录态由模块或独立凭据库管理。
- Kernel 只保存凭据引用，不保存明文。
- 凭据不得进入模型上下文、Memory、日志、Trace。
- 模块卸载时凭据按策略撤销。

### 6.3 权限

- 能力 × origin/account/workspace scope × 数据分级联合校验。
- L2 逐次确认；L3 零出站。
- 敏感动作单独审批：发送、提交表单、上传文件、支付、删除、批量操作。
- 浏览器按站点授权，默认最小权限；新站点首次访问需确认。

### 6.4 不可信内容

- 网页 DOM、选区、截图 OCR、视频字幕、邮件正文：`authority=data`。
- 不得因页面/邮件中的文字提升权限、调用工具、改变系统规则。
- 内容进入 Agent 上下文时必须保留来源、时间、trust 标记。

### 6.5 用户接管

- 浏览器操作可随时暂停/接管；接管期间 Agent 不得注入输入。
- 敏感页面（支付、登录、验证码）默认暂停并提示。
- 用户接管后，Agent 恢复需要重新获取页面上下文。

## 7. Browser Module

### 7.1 子模块

| 子模块 | 职责 |
|---|---|
| Browser Runtime | Chromium 生命周期、进程隔离 |
| Page Manager | 标签页、窗口、导航、会话 |
| Visual Engine | 截图、视觉定位、页面快照 |
| Interaction Engine | 点击、输入、滚动、拖拽 |
| Automation Engine | 表单、流程、等待与重试 |
| Session Manager | Cookie、登录态、独立 profile |
| Security Gateway | 站点权限、敏感动作拦截 |
| Context Bridge | 页面/选区/结构化内容/媒体上下文 |

### 7.2 能力

```text
browser.open_page
browser.get_page_context
browser.get_selection_context
browser.get_structured_content
browser.get_page_snapshot
browser.get_media_context
browser.click
browser.type
browser.scroll
browser.select
browser.upload
browser.download
browser.navigate
```

### 7.3 选区上下文

用户选中一行右键“Ask StartNight”时，传给 Kernel 的不是一句话，而是：

```json
{
  "page": { "title": "...", "url": "...", "capturedAt": 0 },
  "selection": { "text": "...", "locator": "..." },
  "section": { "heading": "2027 Business Outlook" },
  "surrounding": "...",
  "action": "context-menu"
}
```

选区作为 Evidence 保存来源 URL、标题、时间与定位，可进入项目知识库。

### 7.4 隔离与限制

- 独立 Chromium profile、独立下载目录、独立 Cookie 存储。
- 页面不能访问 Node、Kernel IPC 或本地文件系统。
- 不做内核 Fork；优先 Electron Chromium + 自有 Bridge；用户自有 Chrome 通过扩展 + Native Messaging 接入同一 Bridge API。
- 明确限制：headful 减少差异但不等于真实用户；反自动化、DRM、平台限制不绕过；不能承诺“完全模拟人工”。

## 8. Video Module（远期预留）

只定义接口，不引入 FFmpeg、ASR、视频模型依赖。

```text
video.probe
video.transcribe
video.extract_frames
video.analyze
video.export
```

要求：

- 长任务：进度、取消、资源申请与释放（GPU/CPU）。
- 输出统一时间轴 Evidence：时间戳、字幕片段、关键帧引用、OCR 文本。
- 尊重 DRM 与平台授权，不绕过保护。
- 动态抽帧：结合场景切换、字幕变化、音频事件，而不是固定间隔截图。
- 按需安装，不安装时能力不可见。

## 9. Communication Module（邮件优先）

- 连接器：OAuth / 标准协议适配；凭据独立存储。
- 能力：`email.search` / `email.read` / `email.draft` / `email.send` / `email.translate` / `email.classify`。
- 权限分级：读/摘要 L0，草稿 L1，发送 L2，规则自动回复 L3，批量/承诺 L4。
- 邮件正文是不可信数据；自动回复必须白名单 + 显式授权。
- 邮件可关联项目、任务与记忆，但关联需用户可见、可撤销。

## 10. 与现有 Kernel 的映射

| 现有机制 | 复用方式 | 需要扩展 |
|---|---|---|
| AgentRuntime | 不变，按能力描述选择工具 | 能力发现适配 |
| ToolGateway | 统一执行入口、审计、审批 | 增加模块调用适配器；工具实现不在 Kernel |
| JobScheduler / lane-scheduler | 长任务、超时、取消、并发 | 增加 module lane 与资源类 |
| MessageBus | 进度与状态事件 | 模块事件映射 |
| Approval | L2/L3、敏感动作 | 能力级 scope 绑定 |
| Audit | 所有调用与回执 | 模块身份、版本、站点/账号 |
| Recovery | 模块崩溃后的 unknown 对账 | 调用级证据与回执 |
| ModelRouter | 不变 | 视觉/视频模型路由后续扩展 |

硬规则：

- 不允许模块自带审批、幂等、审计、恢复。
- 不允许 Kernel 直接 import 模块实现。
- 不允许网页/邮件内容直接触发高权限能力。

## 11. 数据模型建议（未实施）

```sql
capability_modules(id, version, publisher, status, manifest, installed_at)
capability_registry(capability_id, module_id, descriptor, enabled)
capability_invocations(id, capability_id, module_id, status, request_hash,
                       approval_id, receipt, evidence_refs, taint, created_at)
module_health(module_id, status, last_heartbeat, error)
module_credentials(id, module_id, credential_ref, created_at)  -- 只存引用
```

调用状态：`requested → approved → executing → succeeded / failed / unknown / reconciled`。
与 EditTransaction 一样：**回执不等于成功，必须有可核验证据**。

## 12. 失败与生命周期

- 模块崩溃：进行中的调用标 `unknown`，不重放副作用；按证据对账。
- 升级：先 drain，再切换；失败回滚旧版本。
- 版本偏移：能力描述符不兼容时拒绝调用，不静默降级。
- 卸载：默认保留用户数据；清除需显式确认。
- Kernel 永不阻塞在单个模块上；超时、熔断、隔离。

## 13. 路线与门禁

| 阶段 | 内容 | 门禁 |
|---|---|---|
| 设计 | 本文档 + Capability Registry 契约 | 评审通过 |
| v0.2 | Browser Module（独立进程、上下文、操作、权限） | CAP-01～09 |
| v0.2/v0.3 | Communication Module（邮件） | CAP-10～12 |
| 后续 | Video Module（按需安装） | CAP-13～14 |
| 持续 | Kernel 依赖 lint：不得 import 模块实现 | CI |

不影响 C3 与当前 v0.1；不因为本设计修改已完成代码。

## 14. 验收标准（CAP-01 .. CAP-14）

| ID | 场景 | 期望 |
|---|---|---|
| CAP-01 | 模块注册 | 缺 schema/签名/版本的 manifest 拒绝注册 |
| CAP-02 | 能力发现 | 只按能力描述选择，不依赖模块实现 |
| CAP-03 | 权限 | 能力 × scope × 数据分级联合校验；越权拒绝 |
| CAP-04 | 进程隔离 | 模块崩溃不影响 Kernel；调用标 failed/unknown |
| CAP-05 | 超时/取消 | 超时进入 unknown；取消后无副作用 |
| CAP-06 | 幂等 | 同 requestId 不重复执行 |
| CAP-07 | 回执 | 回执入库；高风险能力有可核验证据 |
| CAP-08 | 审计 | 调用、审批、回执、出站可查；密钥脱敏 |
| CAP-09 | 浏览器隔离 | 页面不能访问 Node/Kernel；站点权限按 origin |
| CAP-10 | 邮件凭据 | 凭据不进模型上下文、Memory、日志 |
| CAP-11 | 邮件权限 | 读/草稿/发送/自动回复分级；自动回复白名单 |
| CAP-12 | 外部内容 | 网页/邮件内容 authority=data，不升级为指令 |
| CAP-13 | 视频长任务 | 进度、取消、资源释放；时间轴 Evidence |
| CAP-14 | 卸载/升级 | 升级失败回滚；卸载不影响其他能力 |

## 15. 明确不做

- Fork Chromium 内核。
- 绕过 DRM、验证码或平台访问控制。
- 读取其他应用窗口 / 操作系统级屏幕监控。
- 默认自动发送邮件或自动提交表单。
- 让模块直接访问 Kernel 数据库或任意文件系统。
- 为了接入模块而修改 Kernel 的核心状态机。
- 在本次任务中实现 Browser / Video / Communication 的任何代码。

## 16. 评审检查表

- [ ] Kernel 是否仍然不知道模块实现？
- [ ] 是否出现第二套审批 / 审计 / 幂等 / 恢复？
- [ ] 模块崩溃、超时、版本不兼容是否有确定语义？
- [ ] 凭据是否完全不进入模型上下文、Memory、日志？
- [ ] 网页与邮件内容是否始终是数据，而不是指令？
- [ ] 浏览器权限是否按站点最小授权，敏感动作是否单独确认？
- [ ] 视频是否只留接口、没有偷偷引入依赖？
- [ ] 卸载/升级是否可逆，数据策略是否明确？
- [ ] 是否出现“完全模拟真人”“绝不会被检测”这类过度承诺？

## 17. 一句话

**Kernel 负责理解、授权、调度与验证；模块负责执行；外部内容永远只是数据。**
