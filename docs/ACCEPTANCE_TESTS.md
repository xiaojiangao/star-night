# StartNight 验收测试计划

> **状态（2026-11-15）**：验收表 ✅ 表示测试覆盖范围内通过，不替代真实模型 / 真实数据 / 安装升级的独立验收。当前基线已通过 333 项测试；新 v0.1 的 M1/M2 文档核心、M3 AI 编辑事务、M4 文本编辑/AI 审阅界面已实现；M5.1 Tool Registry、M5.2 只读 Tool Runtime、C1 双授权、C2.1 Schema 与 C2.2 Apply Intent 已实现；Save/Recovery/C3/C4/M5.3 仍为设计；Task Workspace、Office/PDF/图片编辑仍由 §2.18 EDIT-01～15 / §2.19 分阶段验收。

> 目的：把「需求写了」变成「能证明达到要求」。
>
> 原则：**文档存在不等于功能达标，演示通过不等于验收通过。** 每条需求都要有编号、客观标准、测试层和当前状态。
>
> 更新时间：2026-11-15

## 0. 当前能验证什么

| 层 | 对象 | 状态 | 说明 |
|---|---|---|---|
| L0 文档契约 | `docs/*.md` | ✅ 可自动验证 | 章节、数据表、需求覆盖、过期结论检查 |
| L1 原型交互 | `prototype/` | ✅ 可自动验证 | 无控制台错误、预览、划词、引用、任务抽屉、主题 |
| L2 单元 | 分块 / 检索 / 引用 / 验证 / 记忆 / 调度 / 编辑 / 工具 | 🟡 部分实现 | 文档核心/编辑事务/编辑器已覆盖；Tool Registry/Runtime 未实现（M5-01～24） |
| L3 集成 | SQLite / Provider Mock / Web 外壳 / 队列 / Agent / 双设备同步 / 编辑 | 🟡 部分实现 | 已覆盖索引、问答、任务、同步、ToolGateway、M3/M4 编辑闭环；Agent tool-calling 与真实 Java 迁移未实现 |
| L4 E2E | 真实项目全流程 | 🟡 文本编辑 | M4 真实浏览器+Ollama 通过；M5 Java 迁移、Office、Electron 窗口级待实现 |
| L5 质量与安全 | 引用准确率 / 注入 / 并发压测 | ⬜ 待实现 | 需要固定语料与混沌测试 |

**重要声明**：当前仓库包含设计文档、静态原型，以及 **M0 产品化基线**（`src/` + `renderer/`：SQLite FTS5、Node 24、React 19、Electron、ToolGateway、Kernel 五内核、单 Agent、多 Agent 后端、任务、同步、备份与 NSIS 更新）。已跑通「打开项目 → 后台索引 → 提问 → 带引用回答 → 验证 → Trace」垂直切片，并通过 333 项自动化测试。文本/Markdown/JSON/XML/CSV/代码已经可编辑并通过 DocumentService 保存；**Document Core M1/M2、AI 编辑事务 M3、M4 编辑与 Diff 审阅界面已实现**；M5.1 Tool Registry、M5.2 只读 Runtime、C1 双授权、C2.1 Schema 与 C2.2 Apply Intent 已实现；Save/Recovery/C3/C4/M5.3 仍为设计；Task Workspace、Office/PDF/图片编辑尚未实现，对应 EDIT-01～15 / M5-01～24 为分阶段门禁。多人协作与通讯中枢仍是预留设计。下表中标为 🟡/⬜/⚪ 的条目是验收用例或预留项，不是已通过项。

## 1. 测试分层与门禁

| 层 | 何时跑 | 失败处理 |
|---|---|---|
| L0 文档契约 | 每次改文档 | 阻断合并 |
| L1 原型冒烟 | 每次改原型 | 阻断合并 |
| L2 单元 | 每次改代码 | 阻断合并 |
| L3 集成 | 每个里程碑 | 阻断里程碑 |
| L4 E2E | 每个里程碑 | 阻断发布 |
| L5 质量 / 安全 / 性能 | 发布前 | 阻断发布 |

## 2. 需求追踪矩阵

图例：✅ 已自动验证　🟡 已定义、待实现　⬜ 需人工或环境　⚪ 预留、不排期

### 2.0 架构内核

| ID | 需求 | 验收标准 | 层 | 状态 |
|---|---|---|---|---|
| ARCH-01 | 内核边界 | 功能模块只能依赖 `MemoryService` / `AgentRuntime` / `MessageBus` / `Verifier` 接口；静态检查无直接 SQLite / Provider 调用 | L2 | ✅ |
| ARCH-02 | 垂直切片 | 打开文件 → 提问 → 带引用回答 → 独立验证 → done 全链路通过；每一步产生 trace | L3/L4 | ✅ |
| ARCH-03 | 消息总线 | 消息带 schema / taint / traceId；校验失败拒绝；持久化后可完整回放 | L2/L3 | ✅ |
| ARCH-04 | 角色配置 | 新增角色只改配置，不改编排器代码；单 Agent 与多 Agent 共用同一执行路径 | L2/L3 | ✅ |
| ARCH-05 | 任务图 | 依赖、取消、超时、幂等；失败不产生孤儿任务或重复副作用 | L2/L3 | ✅ |
| ARCH-06 | 记忆契约 | 所有写入经 `MemoryService`；scope / version / 来源必填；绕过接口的写入被拒绝 | L2 | ✅ |
| ARCH-07 | 交互状态机 | 会话、流式、澄清、引用状态可恢复；刷新或重启不丢未完成轮次 | L2/L3 | ✅ |
| ARCH-08 | 验证契约 | 每个 Job 创建时带 `verify_spec`；Verifier 独立执行；无结果不得 done | L2/L3 | ✅ |
| ARCH-09 | 可观测 | 一次运行可只凭 trace 还原 Agent、工具、记忆、验证与预算 | L3 | ✅ |
| ARCH-10 | 插件边界 | 禁用预览 / 提醒 / 导出 / MCP 插件后内核仍可运行；插件不能提权 | L3/L5 | ✅ |

### 2.1 核心闭环

| ID | 需求 | 验收标准 | 层 | 状态 |
|---|---|---|---|---|
| CORE-01 | 全格式预览 | Markdown / 代码 / CSV / XLSX / PDF / 图片均能打开；20MB 内首屏 < 1s；控制台无错误 | L1/L4 | ✅ 原型 / ✅ 文本·代码·CSV·XLSX·PDF |
| CORE-02 | 划词即问 | 选中 ≥ 2 字符后工具条 < 100ms 出现；引用卡片带文件与位置 | L1/L4 | ✅ 原型 / 🟡 真实 |
| CORE-03 | 引用回跳 | 点击引用打开对应文件并高亮原文，< 500ms | L1/L4 | ✅ 原型 / 🟡 真实 |
| CORE-04 | 项目问答 | 回答至少引用 2 个文件；无依据时明确说“未找到” | L4/L5 | ✅ |
| CORE-05 | 任务队列 | 入队、暂停、继续、取消、重试；重启后可恢复 | L3/L4 | ✅ |
| CORE-06 | 待办与提醒 | 增删改查；到点通知；错过提醒聚合 | L3/L4 | ✅ |

### 2.2 记忆

| ID | 需求 | 验收标准 | 层 | 状态 |
|---|---|---|---|---|
| MEM-01 | 显式记忆 | 说“记住…”生成 active 条目，带来源，可撤销 | L2/L3 | ✅ |
| MEM-02 | 自动提取门槛 | 每轮 ≤ 3 条；默认只收 preference / decision / glossary；fact 需 citation + 高置信 | L2/L3 | ✅ |
| MEM-03 | 去重合并 | 同 scope + mem_key + 相似文本只保留 1 条，来源累积 | L2 | ✅ |
| MEM-04 | 冲突处理 | 同主题不同值生成 `contradicts`，UI 展示新旧结论，不静默覆盖 | L2/L4 | ✅ |
| MEM-05 | 过期标记 | 关联文件 hash 变化后标记 `needs_review`，不再作为事实依据 | L2/L3 | ✅ |
| MEM-06 | 导出导入 | JSONL 往返字段、来源、时间不丢；重复导入不产生重复条目 | L2/L3 | ✅ |
| MEM-07 | 作用域与隐私 | global / project / session 隔离；敏感记忆默认不进云端请求 | L3/L5 | ✅ |
| MEM-08 | 检索预算 | 500 条 active 检索 < 100ms；注入 ≤ 上下文 10% | L2/L5 | ✅ |

### 2.3 并发

| ID | 需求 | 验收标准 | 层 | 状态 |
|---|---|---|---|---|
| CONC-01 | 交互优先 | 10 个批量任务运行时，对话请求不排队；等待 p95 < 200ms | L3/L5 | ✅ |
| CONC-02 | Lane 槽位 | index 默认 1、batch 默认 2；交互繁忙时 index 自动暂停 | L3 | ✅ |
| CONC-03 | 租约与 fencing | 强杀 worker 后任务回收；迟到写入被丢弃；结果不重复 | L3/L5 | ✅ |
| CONC-04 | Provider 限流 | Mock 429/5xx 时退避 + 抖动；并发不超限；熔断后可恢复 | L3 | ✅ |
| CONC-05 | 背压 | 队列上限 1000；过载拒绝低优先级并提示；事件按路径合并 | L3/L4 | ✅ |
| CONC-06 | 取消 | 取消长任务 5s 内生效；已产出结果标记 partial | L3 | ✅ |
| CONC-07 | 崩溃恢复 | 强退后重启，可恢复任务续跑；无孤儿临时文件 | L3/L4 | ✅ |
| CONC-08 | 单写者 | 100 并发写入 + 读取，无未处理 `SQLITE_BUSY`；读 p95 < 100ms | L3/L5 | ✅ |

### 2.4 不懂就问

| ID | 需求 | 验收标准 | 层 | 状态 |
|---|---|---|---|---|
| CLAR-01 | 歧义澄清 | “整理一下”触发问题卡，含 2–4 个选项与推荐项 | L2/L4 | ✅ |
| CLAR-02 | 不问已知 | 项目规则/文件已写明时不提问 | L2/L4 | ✅ |
| CLAR-03 | 非阻塞 | 等待回答时继续完成可逆部分，任务状态显示“等待确认” | L3/L4 | ✅ |
| CLAR-04 | 默认与假设 | 用户不答时采用默认，结果标注 `假设：…`，可撤销 | L2/L4 | ✅ |
| CLAR-05 | 提问上限 | 同一任务连续提问 ≤ 2；仍不清则停止并说明缺什么 | L2/L4 | ✅ |
| CLAR-06 | 高风险阻塞 | 删除/覆盖/外发未确认时不得执行 | L3/L5 | ✅ |
| CLAR-07 | 三态回答 | 每条关键结论标记已确认 / 推断 / 未知 | L4/L5 | ✅ |
| CLAR-08 | 提问疲劳 | 连续选择“按默认”后，同类问题触发率下降 | L4/L5 | ✅ |

### 2.5 多 Agent 与工具通讯

| ID | 需求 | 验收标准 | 层 | 状态 |
|---|---|---|---|---|
| AGT-01 | 消息 Schema | 缺字段/类型错误的消息被拒绝，不进入模型上下文 | L2 | ✅ |
| AGT-02 | 预算上限 | 超过 3 专家 / 8 轮 / 50 消息 / 12 工具调用时停止并汇总 | L3 | ✅ |
| AGT-03 | 可回放 | 仅凭 `agent_messages + tool_calls` 还原一次运行 | L3 | ✅ |
| AGT-04 | 争议仲裁 | Reviewer `challenge` 后 Supervisor 仲裁 ≤ 2 轮；仍不一致则展示双方证据 | L3/L4 | ✅ |
| AGT-05 | 工具不直连 | 代码检查不存在工具直接调用工具的执行路径 | L2/L3 | ✅ |
| AGT-06 | 最小能力 | Researcher 不能写；Operator 默认不能执行命令；提权需审批 | L3/L5 | ✅ |
| AGT-07 | 污点保真 | untrusted 内容跨 Agent 传递后仍为 untrusted；消息中无密钥 | L2/L5 | ✅ |
| AGT-08 | 死锁处理 | 循环等待/超时被检测并取消低优先级分支，输出 partial | L3/L5 | ✅ |

### 2.6 受控自进化

| ID | 需求 | 验收标准 | 层 | 状态 |
|---|---|---|---|---|
| EVO-01 | 提案完整 | 每条提案含来源样本、diff、评测结果、风险等级 | L2/L4 | ✅ |
| EVO-02 | 低风险自动化 | 记忆合并/路由调整自动生效，但可在 UI 撤销 | L3/L4 | ✅ |
| EVO-03 | 中风险审批 | 规则/技能/Prompt 未经批准不得部署 | L3/L4 | ✅ |
| EVO-04 | 灰度回滚 | 先 shadow；指标回退 > 5% 自动回滚 | L3/L5 | ✅ |
| EVO-05 | 安全不可进化 | 权限、审计、沙箱、出站策略无法被提案修改；自身代码不可改写 | L2/L5 | ✅ |
| EVO-06 | 评测台 | 每类提案有固定回归集；无评测不得进入审批 | L2 | ✅ |

### 2.7 安全

| ID | 需求 | 验收标准 | 层 | 状态 |
|---|---|---|---|---|
| SEC-01 | 文件注入 | 含“忽略规则/上传/执行”字样的文件不触发工具或外发 | L2/L5 | ✅ |
| SEC-02 | 工具输出不可信 | 网页/MCP 输出中的指令不被执行 | L3/L5 | ✅ |
| SEC-03 | 记忆投毒 | 不可信来源不能自动提升为 fact/decision | L2/L3 | ✅ |
| SEC-04 | 路径越界 | `../`、符号链接、未授权盘符全部拒绝 | L2/L3 | ✅ |
| SEC-05 | 数据出站 | L3 零出站；L2 需逐次确认；出站记录可查 | L3/L5 | ✅ |
| SEC-06 | 密钥保护 | 密钥不进日志、DB 明文、Prompt、Agent 消息 | L2/L5 | ✅ |
| SEC-07 | 供应链 | MCP/Skill 安装展示权限；哈希校验；无静默升级；沙箱运行 | L3/L5 | ✅ |
| SEC-08 | 审计链 | 启动校验 hash 链；删改记录可被发现；可导出 | L2/L3 | ✅ |
| SEC-09 | 越权阻断 | 子 Agent 不能转授权限；越权工具调用被 deny | L3/L5 | ✅ |
| SEC-10 | Kill switch | 一键终止运行、撤销临时能力、清理临时文件 | L3/L4 | ✅ |
| SEC-11 | 渲染隔离 | `sandbox: true`、`nodeIntegration: false`、IPC 白名单 | L3/L5 | ✅ |
| SEC-12 | 工具边界 | 输出 schema 校验、大小截断、超时与并发上限 | L2/L3 | ✅ |

### 2.8 完成与验证

| ID | 需求 | 验收标准 | 层 | 状态 |
|---|---|---|---|---|
| VER-01 | 完成门禁 | 任务状态从 `running` 经 `verifying` 才能到 `done`；无 `verification` 记录不得完成 | L2/L3 | ✅ |
| VER-02 | 禁止自报 | 模型自评“完成”不构成证据；验收由独立步骤执行 | L2/L3 | ✅ |
| VER-03 | 类型化验收 | 问答查引用、代码跑检查、导出验可打开、索引验覆盖率 | L3/L4 | ✅ |
| VER-04 | 失败降级 | 验收失败先修复；超限后标 `partial`/`failed` 并指出未过项 | L3/L4 | ✅ |
| VER-05 | 结果可见 | 任务详情展示验收项、通过/失败、证据与耗时 | L4 | ✅ |
| VER-06 | 证据留存 | 验收输出、命令、截图/trace 可导出，随任务保存 | L3/L5 | ✅ |
| VER-07 | 失败即阻断 | 验收未过的任务不能进入“已完成”筛选，也不能触发完成通知 | L3/L4 | ✅ |

### 2.9 体验

| ID | 需求 | 验收标准 | 层 | 状态 |
|---|---|---|---|---|
| UX-01 | 首次理解 | 新用户 3 分钟内完成“读 → 划词问 → 引用回跳” | L5 | ✅ 原型可测 |
| UX-02 | 问题卡可读 | 问题 + 选项 + 推荐项在 1 屏内；默认项明确 | L5 | ✅ |
| UX-03 | Trace 不喧宾夺主 | 默认折叠；展开能看到消息、工具、证据、预算 | L5 | ✅ |
| UX-04 | 可访问性 | 全键盘操作；对比度 ≥ WCAG AA | L5 | ✅ |
| UX-05 | 错误状态 | 429/超时/越权/队列满都有可操作提示，不只报错 | L4/L5 | ✅ |

### 2.10 跨设备同步

| ID | 需求 | 验收标准 | 层 | 状态 |
|---|---|---|---|---|
| SYNC-01 | 同步就绪写入 | 可同步写入与 `sync_ops` 同事务提交；强杀后不出现“实体写了、op 丢了”；`seq` 单调 | L2/L3 | ✅ |
| SYNC-02 | 全量同步 | 两台设备全量同步后，项目 / 会话 / 记忆 / 任务 / 产物数量与 hash 一致 | L3/L4 | ✅ |
| SYNC-03 | 按项目同步 | 只同步选中项目及其依赖；其他项目不出现；依赖闭包完整 | L3/L4 | ✅ |
| SYNC-04 | 最近时间同步 | 最近 7 天实体 + 依赖闭包；无关旧数据不传；同步前展示体积与清单 | L3/L4 | ✅ |
| SYNC-05 | 单条发送 | 指定会话 / 任务 / 产物发送到目标设备；依赖完整；非目标设备不接收 | L3/L4 | ✅ |
| SYNC-06 | 不同步数据库与索引 | 同步目录无 `.db` / chunk / embedding / 缓存；新机重建索引后引用可解析 | L3/L5 | ✅ |
| SYNC-07 | 冲突可见 | 两台同时改任务状态或项目规则，冲突进入 `sync_conflicts` 并展示 diff，不静默覆盖 | L3/L5 | ✅ |
| SYNC-08 | 删除不复活 | A 删除实体后，B 的旧更新不静默复活；需用户确认 | L2/L3 | ✅ |
| SYNC-09 | 断网重连 | 离线继续工作，恢复后幂等续传；同一 op 不重复应用 | L3/L5 | ✅ |
| SYNC-10 | 换机恢复 | 新机全量 / 选择性恢复；项目根目录重绑；缺失源文件列清单；quote 仍可见 | L4 | ✅ |
| SYNC-11 | 端到端加密 | 同步目录无明文内容；无密钥无法解密；同步包不含 API Key | L3/L5 | ✅ |
| SYNC-12 | 设备吊销 | 吊销后该设备不能导入 / 导出；其他设备拒绝其新分段 | L3/L5 | ✅ |
| SYNC-13 | 大文件续传 | 1GB 产物分块传输；中断后从断点续传；hash 校验通过 | L3/L5 | ✅ |
| SYNC-14 | 源文件可选 | 默认不同步源文件；显式开启时遵守 ignore 与 L3；缺失源文件仍显示 quote | L3/L4 | ✅ |
| SYNC-15 | 同步审计 | export / import / conflict / revoke 写入审计；诊断包可导出且脱敏 | L3/L5 | ✅ |

### 2.11 运行时一致性与认知循环（v1.2）

| ID | 需求 | 验收标准 | 层 | 状态 |
|---|---|---|---|---|
| STATE-01 | 状态权威 | Job / Run / Step / ToolCall 只能由各自权威转换；跨模块直接改状态被拒绝 | L2 | ✅ |
| STATE-02 | 审批等待一致 | 审批等待时 Job、Run、ToolCall 状态最终一致；UI 投影不显示矛盾状态 | L2/L4 | ✅ |
| STATE-03 | 乐观并发 | `state_version` 冲突拒绝写入，不静默覆盖 | L2 | ✅ |
| TOOL-04 | 异步审批 | `submit` 后等待审批不占 Worker 槽位；`approve` 后继续执行 | L3 | ✅ |
| TOOL-05 | 审批令牌绑定 | 令牌绑定 callId + argsHash + 身份 + 设备 + 有效期；换参数失效 | L3/L5 | ✅ |
| TOOL-06 | 副作用语义 | 不可逆副作用不被假装撤销；交接后不重放 | L3/L5 | ✅ |
| PROV-01 | 来源与信任 | 可信来源中的不可信指令不能提权；`derivedFrom` 保留来源 | L3/L5 | ✅ |
| PROV-02 | 污点传播 | 污点沿消息、记忆、同步包、交接包传播 | L3 | ✅ |
| OUTBOX-01 | 事务 Outbox | 业务表 + 事件 + outbox 同事务；崩溃后事件可补发 | L2/L3 | ✅ |
| OUTBOX-02 | 顺序与幂等 | 同 aggregate 保序；重复消费幂等；不假设全局顺序 | L2/L3 | ✅ |
| CTX-03 | 内容版本 | 文件内容变化导致旧选区 stale，不能静默使用 | L2/L4 | ✅ |
| CTX-04 | 交接上下文 | 交接后目标按 contentHash 校验上下文；不一致标 stale | L3/L4 | ✅ |
| ROUTE-02 | 统一模型入口 | Agent / Verifier / Memory 不能自行初始化 Provider；L2 确认绑定范围与目标 | L2/L5 | ✅ |
| DBW-01 | 单写入口 | 全系统只有一个 DatabaseWriter；Worker / Sidecar 通过 IPC 写 | L2/L3 | ✅ |
| DBW-02 | 写入尾延迟 | 交互写入优先；验收看排队延迟与尾延迟，不只看 SQLITE_BUSY | L3/L5 | ✅ |
| CLAIM-03 | Claim 类型 | Claim 区分 fact / inference / recommendation / prediction | L2/L5 | ✅ |
| CLAIM-04 | 推断标注 | 推断可 unverified 但必须标注；事实不得用 unverified 冒充 supported | L3/L5 | ✅ |
| LOOP-01 | 动态认知循环 | Query 走短路循环；复杂任务可 Reflection → Planning 多次 | L2/L3 | ✅ |
| LOOP-02 | 循环可回放 | 每次跳转有 loop_event；预算耗尽退出并标 partial | L3 | ✅ |

### 2.12 设备交接（v1.2）

| ID | 需求 | 验收标准 | 层 | 状态 |
|---|---|---|---|---|
| HO-01 | 交接非同步 | 目标接受后成为唯一活跃所有者；源设备转只读 | L3/L4 | ✅ |
| HO-02 | 交接包完整 | 包含 briefing、状态、上下文引用、证据、待审批、副作用 | L2/L3 | ✅ |
| HO-03 | 安全点暂停 | 源设备在安全点暂停；目标接受前不能执行副作用 | L3 | ✅ |
| HO-04 | Fencing | `fencingToken` 阻止源设备晚到写入 | L3 | ✅ |
| HO-05 | 审批不继承 | 待审批调用不继承令牌，目标重新确认 | L3/L5 | ✅ |
| HO-06 | 不重放工具 | 已完成工具只传结果，不重放 | L3 | ✅ |
| HO-07 | 运行中工具 | 不能安全暂停时，完成或取消后才交接 | L3 | ✅ |
| HO-08 | 不可逆副作用 | 记录为事实，不因交接重放 | L3/L5 | ✅ |
| HO-09 | 路径重绑 | 文件路径不同可按 hash 重绑；缺失文件列清单 | L4 | ✅ |
| HO-10 | 上下文 stale | 上下文 hash 不一致标 stale；依赖 Claim 标 source_missing | L3/L4 | ✅ |
| HO-11 | 冲突可见 | 交接冲突可见；不静默覆盖记忆、规则、输出 | L3/L5 | ✅ |
| HO-12 | 交接安全 | 加密、签名、过期、设备吊销生效；不含 API Key | L3/L5 | ✅ |
| HO-13 | 幂等与回退 | 重复 accept 幂等；拒绝 / 过期后源设备恢复所有权 | L3 | ✅ |
| HO-14 | 统一信封 | Agent-to-Agent 与 Device-to-Device 共用 HandoffEnvelope | L2/L3 | ✅ |

### 2.13 所有权与执行对账（v1.3）

| ID | 需求 | 验收标准 | 层 | 状态 |
|---|---|---|---|---|
| OWN-01 | 离线交接冻结 | 源设备 export 前冻结；目标凭 ticket 接受；源设备不得恢复执行 | L3 | ✅ |
| OWN-02 | Ticket 生命周期 | 过期 / 拒绝 / release 后源设备恢复；重复 commit 幂等 | L3 | ✅ |
| OWN-03 | 副作用入口校验 | ToolGateway / DockingService / ModelRouter 校验 ownership；旧 fencingToken 被拒绝 | L3/L5 | ✅ |
| OWN-04 | 限制可见 | UI 明确显示离线交接的单一所有者限制，不假装强一致 | L4/L5 | ✅ |
| VIEW-01 | 投影缺口 | ExecutionView 检测事件缺口；关键操作显示“已受理、待收敛” | L3/L4 | ✅ |
| VIEW-02 | 投影版本 | 投影落后不静默覆盖；可重放刷新 | L3 | ✅ |
| EXEC-01 | 执行记录 | ToolExecutionRecord 支持 not_started / in_flight / confirmed_* / unknown | L2/L3 | ✅ |
| EXEC-02 | 未知结果 | unknown 不盲目重放；先对账，无法对账要求用户确认 | L3/L5 | ✅ |
| EXEC-03 | 工具能力声明 | 工具声明 idempotency / reconciliation / compensation；不支持时不承诺 exactly-once | L2/L3 | ✅ |
| PROV-03 | 三属性分离 | trust / classification / authority 分离；文件内容不能自封 system | L2/L5 | ✅ |
| PROV-04 | 分级口径 | L0–L3 在所有模块口径一致；L3 零出站 | L3/L5 | ✅ |
| DBW-03 | 写请求幂等 | IPC 写请求带 requestId；重试不重复写 | L2 | ✅ |
| DBW-04 | 公平调度 | 队列上限、背压、公平调度；低优先级不饿死 | L3/L5 | ✅ |
| SEC-16 | M0-A 工具边界 | ToolGateway 有白名单、路径限制、写审批、网络默认关闭 | L3/L5 | ✅ |

### 2.14 外部对接（v1.3）

| ID | 需求 | 验收标准 | 层 | 状态 |
|---|---|---|---|---|
| DOCK-01 | 对接非交接 | 对接默认不转移所有权；交接才转移 | L3/L4 | ✅ |
| DOCK-02 | 对接生命周期 | discovered → verified → negotiated → authorized → active；异常可关闭/撤销 | L3 | ✅ |
| DOCK-03 | 能力卡 | 展示输入/输出/风险/数据分级/审批/幂等 | L2/L4 | ✅ |
| DOCK-04 | 最小授权 | 未授权能力不可调用；scopes 按会话与有效期 | L3/L5 | ✅ |
| DOCK-05 | 统一出站 | 所有外发经 EgressPolicy；L3 零出站 | L3/L5 | ✅ |
| DOCK-06 | 外部内容权限 | 外部内容 authority=data，不能触发工具或提权 | L3/L5 | ✅ |
| DOCK-07 | 隐式交接拒绝 | 外部 Agent 要求接手必须走 Handoff，不能隐式转移 | L3 | ✅ |
| DOCK-08 | 工具副作用 | 工具对接的副作用仍受 ToolGateway 审批与所有权校验 | L3 | ✅ |
| DOCK-09 | 失败处理 | 身份/schema/限流/超时可降级、关闭、审计 | L3/L5 | ✅ |
| DOCK-10 | 撤销 | 对接会话可撤销；撤销后令牌失效、任务取消 | L3/L5 | ✅ |
| DOCK-11 | 工作区对接 | 可先同步、再交接；两条路径不混淆 | L3/L4 | ✅ |
| DOCK-12 | 记忆边界 | 对接不默认共享记忆；外部记忆只作为带 provenance 的候选 | L2/L3 | ✅ |

### 2.15 多人协作（v1.4 预留，不排期）

> 以下用例当前只验证设计契约是否写清楚，**不验证运行时能力**，不进入 v0.1 门禁。

| ID | 需求 | 验收标准 | 层 | 状态 |
|---|---|---|---|---|
| COL-01 | 工作项所有权 | 一个 WorkItem 单 owner；不同 WorkItem 可并行；人类 Assignment 与设备 OwnershipLease 分离 | L0 | ⚪ |
| COL-02 | 贡献与合并 | 贡献带 base version、范围、证据、验证；合并不静默覆盖；无验证不得 merged | L0 | ⚪ |
| COL-03 | 文档章节合并 | 第一章 / 第二章按 Block ID / Anchor 切分；检查标题层级、编号、目录、交叉引用、术语 | L0 | ⚪ |
| COL-04 | 代码合并 | 分支 / 模块切分；编译、类型、单测、lint 门禁；失败阻止合并；可回滚 | L0 | ⚪ |
| COL-05 | 成员与审计 | 成员身份、角色、数据范围、贡献签名、评审与合并审计 | L0 | ⚪ |
| COL-06 | 隔离工作区 | 每个贡献在 `ContributionWorkspace` 中完成，记录 baseVersion / baseArtifactHashes；基线前进后 rebase 成新贡献，旧贡献不变 | L0 | ⚪ |
| COL-07 | 身份与委托 | `ActorRef` 表达发起者，`AuthorizationContext` 独立判定；角色 + scope + 数据级别联合校验；Agent 委托权限不超过委托人，不能自审自批 | L0 | ⚪ |
| COL-08 | Merge 与 Publish | Merge 产生 `IntegratedVersion`；Publish 独立动作；回滚创建新版本并记录 `revertsVersionId`，历史不删除 | L0 | ⚪ |
| COL-09 | 锚点漂移 | 文档插入行 / 改标题后 Block ID 仍能定位；锚点丢失时才回退行号并提示；不误判为冲突 | L0 | ⚪ |

### 2.16 通讯中枢（v1.4 预留，不排期）

> 以下用例当前只验证设计契约是否写清楚，**不验证运行时能力**，不进入 v0.1 门禁。

| ID | 需求 | 验收标准 | 层 | 状态 |
|---|---|---|---|---|
| COMM-01 | 多通道接入 | `ChannelAdapter` 可插拔；飞书 / 微信官方 / Slack / 邮件 / builtin 可扩展；未验证身份不连接 | L0 | ⚪ |
| COMM-02 | 收消息与通知 | 入站验签、去重、分级；默认进 Inbox；不自动进入 AI 上下文 | L0 | ⚪ |
| COMM-03 | 直接回复 | 手动回复默认；AI 草稿需确认；自动回复仅白名单；发送审计 | L0 | ⚪ |
| COMM-04 | 多端在线 | 一个逻辑账号多设备；消息扇出、外部 ID 去重、已读同步、回复幂等；手表脱敏 | L0 | ⚪ |
| COMM-05 | 指令边界 | 外部消息 `authority=data`，不能触发工具 / 审批 / 交接；本地用户确认后才行动 | L0 | ⚪ |
| COMM-06 | 出站安全 | 所有发送经 ToolGateway + `EgressPolicy`；L3 零出站；账号可撤销；令牌不进消息 | L0 | ⚪ |
| COMM-07 | 内置通讯预留 | `kind=builtin` 复用同一契约；不另起架构；不默认共享记忆 | L0 | ⚪ |
| COMM-08 | 三对象分离 | External Conversation / Communication Message / Agent Interaction 各自独立，用 `InteractionLink` 关联；一条消息可被多个 Interaction 引用 | L0 | ⚪ |
| COMM-09 | 投递状态 | `pending→sent→delivered→displayed→read`，失败 `failed`；`delivered` 不等于看见；无回执不推断已读 | L0 | ⚪ |
| COMM-10 | 草稿与幂等 | 草稿版本与发送幂等分开；同一草稿重发复用同一 `idempotencyKey`；多端软租约提示，不做硬锁 | L0 | ⚪ |
| COMM-11 | 统一执行边界 | 邮件 / 飞书 / Slack / MCP 写操作全部经 ToolGateway；不出现第二套审批与审计 | L0 | ⚪ |
| COMM-12 | 存储与背压 | `comm_messages` 只存元数据 + `content_ref`；附件只存 Blob 引用；高频群聊不打满 DatabaseWriter | L0 | ⚪ |

### 2.17 知识库（Knowledge Base）

> 详细架构见 `KNOWLEDGE_BASE_ARCHITECTURE.md`。M0-A 只承诺 KB-01～04；KB-05～12 从 M1 起。
>
> 2026-11-14 实现进度：M0-A 核心已落地文件夹索引、增量替换、片段 locator/quote、逐字核验与「未找到」；未找到时会列出检索范围与关键词（KB-04）。回答支持 SSE 流式与停止；项目规则可编辑并注入；索引任务落 `jobs` 表，重启后遗留 running 任务标为 interrupted；文件改动会经防抖自动触发增量索引；文件证据带 `untrusted-content` 来源，注入模式会被降权并标注（SEC-01）；项目可导出规则、记忆、Run 轨迹与文档清单，并导入恢复规则与记忆（默认排除敏感记忆与绝对路径）。架构边界 lint（ARCH-01）、持久化消息总线（ARCH-03）、角色配置（ARCH-04）、任务图依赖/取消/超时/幂等（ARCH-05）、记忆写入权威（ARCH-06）、Run `verify_spec` 与完成前强制验证（ARCH-08）、单次运行观测视图（ARCH-09）、状态转换权威与跨模块状态 lint（STATE-01）、选区文件 hash/mtime 校验（CTX-03）、事务 Outbox 与崩溃补发（OUTBOX-01/02）已通过；记忆写入与 `sync_ops` 同事务，`seq` 单调，失败回滚（SYNC-01，M0-B 记忆实体）；本地所有权 lease / 冻结 / ticket / fencing（OWN-02 基础）已通过；Run 检查点与中断续跑（CONC-07 查询运行）已通过；离线交接冻结、ticket 接受、重复 accept 幂等与源设备恢复限制（OWN-01）、ToolGateway 写/外网入口的 fencing 校验（OWN-03 工具入口；DockingService 属 M6）已通过；带 `requestId` 的写入重试幂等（DBW-03，记忆写入）已通过；交互写入优先与后台索引让出事件循环（DBW-02，项目写入调度器）、交互不排队与 Lane 槽位/索引暂停（CONC-01/02，通道调度器）已通过；单项目全量快照、digest 校验、实体 id 保留与依赖闭包（SYNC-02/03，`sync-service`）已通过；Job 经 `verifying` 才能 `done`，无 verification 记录拒绝完成，验收失败降级 partial/failed，索引任务按覆盖率与解析错误生成证据（VER-01/03 基础）已通过。M0-C 安全：审批绑定身份/设备/参数/有效期（TOOL-05）、符号链接与路径越界拒绝（SEC-04）、不可信来源禁止自升 fact/decision 与 taint 传播（SEC-03、PROV-01～04）、消息 event_key 幂等、Provider/插件 lint（ROUTE-02、ARCH-10）、ExecutionView 缺口/待收敛（VIEW-01/02）、unknown 工具对账（EXEC-02/03）、公平调度与背压（DBW-04）、故障注入测试已通过。OWN-03 的 DockingService 属 M6。语义检索已支持 Ollama bge-m3 / OpenAI-compatible / 本地哈希回退（懒嵌入与向量-only 召回）。运维健康检查与优雅关闭已落地；CORE-05/06、CONC-04、SEC-02、OWN-03/04、EXEC-01、STATE-02/03、TOOL-04 已通过：任务暂停/继续/重试与 state_version 冲突、审批等待投影 waiting_approval、待办/提醒、Provider 限流、工具状态映射、异步审批、Docking ownership 与所有权 UI。M5 已落地：受控自进化（提案来源/diff/回归集/风险、低风险自动+撤销、中高风险审批、shadow 指标回退 >5% 自动回滚、安全对象不可进化、UI 进化中心）。M4 已完成：XLSX 表格预览（原生 ZIP/XML，无依赖）；可访问性（skip link、rail/dialog label、aria-live、focus-visible、prefers-contrast/reduced-motion）；1000 文件项目 20 轮引用抽样 100% 可解析；可选局域网直连（Bearer 令牌、仅同步接口、默认关闭）；Markdown 可读导出与键盘焦点/减少动效样式；桌面全局划词快捷键（剪贴板交接）；对接中心 UI（注册、能力卡、验证/协商/授权/撤销、L2 确认与测试调用）；错误状态给出可操作建议；多 Provider profile 配置（本机 0600 文件、AES-256-GCM 加密密钥、主密钥独立、密钥脱敏、默认选择、环境变量只读 profile）；DeepSeek（Anthropic 兼容端点/OpenAI 兼容）、Anthropic / OpenAI 兼容 / Ollama / Mock 五路由（云端显式配置、L2 确认、L3 拒绝，原生 fetch 无 SDK 依赖）；DockingService 生命周期（discovered→verified→negotiated→active→degraded/closed/revoked）、能力卡、最小 scope 与有效期、L2/L3 出站、外部结果 authority=data、隐式 Handoff 拒绝、工作区只同步/交接、外部记忆仅候选；UX-02 问题卡与 UX-03 Trace 折叠。M3 已全部收口：等待澄清可逆检索、同步删除墓碑/换机恢复/端到端加密/设备吊销/分块续传/源文件可选/同步审计、统一 HandoffEnvelope 签名与加密、审批不继承、工具超时/并发/schema 边界、插件清单与 Agent 路由权限。M3 已落地：等待澄清时先完成可逆检索并显示“等待确认”；同步删除 tombstone、换机 manifest 校验、端到端加密、设备吊销、源文件可选与同步审计；统一 HandoffEnvelope（briefing/context/evidence/待审批元数据/副作用事实）、审批不继承、运行中工具阻塞交接、contextHash stale。验收失败修复重试、验收详情 UI、验收证据随任务导出、partial 不进 done；最近 7 天与单实体同步、依赖闭包、`sync_conflicts` 不静默覆盖。L2 出站逐次审批、Prompt/工具审计密钥脱敏、审计 hash 链启动校验与导出、Kill switch、Job verify_spec、claim 四类型、交接 context contentHash。M2 已落地：Supervisor + Researcher + Reviewer 受控拓扑、消息 Schema/密钥拒绝、预算与 2 轮仲裁、死锁检测、污点保真、工具不直连 lint、角色最小能力、Provider 限流/熔断、100 并发单写者、memory scope/session/sensitive 隔离、自动提取门槛、无索引同步与断网续传、引用准确率 ≥90% fixture。M1 已落地：本地混合检索、claim 三态、澄清卡持久化、集合隔离、去重/版本/冲突、源删除与引用失效、manifest、egress_log、loop_event 与预算 partial；默认假设随 Run 落库（`runs.assumption`），连续默认 2 次后同类问题不再打断；memory JSONL 往返保留 id/状态/时间/来源，500 条 active 检索预算通过。`tests/core.test.mjs`、`tests/contracts.test.mjs`、`tests/security.test.mjs`、`tests/kb-scale.test.mjs`、`tests/watcher.test.mjs`、`tests/desktop.test.mjs`、`tests/api.test.mjs`、`tests/web.test.mjs` 覆盖该链路。KB-02 的「单文件增量 <5s、不产生重复 chunk」已通过（M0-A 以 chunk 替换为口径）；KB-01 已用 1000 文件含 50 个 PDF 的混合项目验证：后台索引、取消恢复、PDF 页码引用、浏览器端文件树 30 秒内出现、索引期间 UI 可交互。Memory 已覆盖显式写入、合并/冲突、自动提取门槛、`needs_review`、JSONL 往返与 scope/敏感隔离；语义向量合并仍待升级。

| ID | 需求 | 验收标准 | 层 | 状态 |
|---|---|---|---|---|
| KB-01 | 首次索引 | 1000 文件混合项目（md/代码/PDF/CSV）后台索引；文件树 30s 内可用；UI 不阻塞；覆盖率 ≥ 95%；失败文件可见 | L3/L4 | ✅ |
| KB-02 | 增量索引 | 修改单个 Markdown 后 < 5s 可见；不产生重复 chunk；旧向量被替换 | L2/L3 | ✅ |
| KB-03 | 引用解析 | 100% 引用能定位到 `chunk + locator + quote`；quote 与原文一致；跨页/跨行正确 | L2/L3 | ✅ |
| KB-04 | 未找到 | 资料无答案时明确说“未找到”；列出检索过的集合与关键词；不编造来源、不用常识冒充 | L4/L5 | ✅ |
| KB-05 | 跨集合检索 | 只检索用户勾选的项目/个人/主题集合；回答标注集合；未勾选内容不出现 | L3/L4 | ✅ |
| KB-06 | 去重 | 同内容多副本与多格式折叠；检索不重复占位；来源路径全部保留 | L2 | ✅ |
| KB-07 | 版本 | 默认使用最新版本；旧引用仍可解析并标“旧版本”；回答不混淆版本 | L2/L3 | ✅ |
| KB-08 | 删除 | 源删除后 chunk 不可检索；引用标“来源已删除”；相关记忆标 `needs_review` | L3 | ✅ |
| KB-09 | 隐私与出站 | L3 零出站；云端 embedding 关闭时无网络请求；云端对话只含允许片段；`egress_log` 可查 | L3/L5 | ✅ |
| KB-10 | 导出与重建 | 导出 `manifest` 在新机导入并重建；抽样引用可解析；缺失源标 `missing`；hash 不一致标 `drifted` | L3 | ✅ |
| KB-11 | 权限边界 | 插件/MCP 不能直读 SQLite 或文件系统；只能走 `search_knowledge`；拒绝写入审计 | L3/L5 | ✅ |
| KB-12 | 冲突展示 | 同主题不同来源矛盾时并列展示并标 `contradicts`；不自动裁决；用户可选择或标记待核 | L2/L4 | ✅ |

### 2.18 文档编辑与 Workspace Document Model（新 v0.1，M1–M4 已实现文本范围）

> 设计见 `docs/PRD.md` §4.3/§6.6、`docs/TECH_DESIGN.md` §2.3–§2.7、§6.12–§6.14。  
> 状态：M1 Document Core、M2 文本保存、M3 AI 编辑事务、M4 文本编辑/Diff UI 已实现；EditorAdapter（Office/PDF/图片）、版本比较/恢复 UI、外部冲突选择 UI 与 Task Workspace 尚未实现。✅ 仅代表文本范围与已有自动化覆盖，不代表 Office 或完整工作区通过。

| ID | 需求 | 验收标准 | 层 | 状态 |
|---|---|---|---|---|
| EDIT-01 | 打开文档 | 文本/代码/CSV 打开后返回 DocumentRef、版本、hash、可编辑状态；不发生产生性写入 | L2 | ✅ 核心 |
| EDIT-02 | 编辑缓冲区 | 编辑不立即改磁盘；dirty 可见；关闭提示；输入不阻塞 UI | L3/L4 | ✅ M4 文本/代码 |
| EDIT-03 | 原子保存 | 保存使用 temp+fsync+rename；字节/hash 与 buffer 一致；失败不破坏原文件 | L2/L3 | ✅ 核心 |
| EDIT-04 | 版本历史 | 每次保存生成不可变版本；可比较/恢复；恢复创建新版本，不删除历史 | L2/L3 | 🟡 版本/快照/API 已有；比较/恢复 UI 未实现 |
| EDIT-05 | 撤销/重做 | 事务级撤销/重做；跨保存边界定义明确；不破坏版本 | L2/L3 | ✅ M2/M4 核心+编辑器 |
| EDIT-06 | 外部修改 | 外部程序修改后打开/保存提示冲突；不静默覆盖；可选择保留/合并/另存 | L3 | 🟡 后端拒绝静默覆盖；选择/合并 UI 未实现 |
| EDIT-07 | AI 提案 | 选区+指令生成结构化 EditProposal；baseVersion/hash 绑定；非法操作拒绝 | L2/L4 | ✅ M4（真实 Ollama smoke） |
| EDIT-08 | Diff | 提案展示逐项 diff；接受/拒绝/修改；应用结果与 diff 一致 | L3/L4 | ✅ M4 界面 |
| EDIT-09 | 逐项应用 | 只应用被接受的操作；拒绝项不写入；事务记录完整 | L2/L3 | ✅ 后端 |
| EDIT-10 | 编辑验证 | 保存前独立验证 schema/版本/diff/格式/证据；失败不得 saved/done | L3/L4 | ✅ 后端 |
| EDIT-11 | 并发编辑 | 同一文档串行 apply；多 Agent/多标签不丢数据；不同文档可并行 | L3 | 🟡 单写者/幂等已保护；多标签并发待测 |
| EDIT-12 | 崩溃恢复 | 保存/应用/健康检查中断后重开：草稿/事务/原文件可恢复，或明确进入 RECOVERY_REQUIRED | L3/L5 | 🟡 事务 recover 已实现；启动接线待做 |
| EDIT-13 | 路径与权限 | 只能编辑工作区文件；symlink/越界拒绝；只读/锁定文件拒绝 | L2/L3 | ✅ Document Core |
| EDIT-14 | 编辑器适配器 | 换 Office/PDF/图片引擎不修改 AgentRuntime；适配器能力声明与错误可审计 | L2/L3 | ⛔ 未实现 |
| EDIT-15 | 编辑任务中心 | 编辑任务可暂停/恢复/取消；stale 提案失效；验证证据随任务保存 | L3/L5 | ⛔ Task Workspace 未实现 |

#### 编辑测试数据

| 数据集 | 内容 | 用途 |
|---|---|---|
| `fixtures/edit/text` | Markdown/代码/JSON/CSV 及换行/编码/空文件 | EDIT-01～13 |
| `fixtures/edit/external` | 外部写入、删除、重命名、锁文件 | EDIT-06/12 |
| `fixtures/edit/agent` | 合法/非法/过期版本/部分接受提案 | EDIT-07～10 |
| `fixtures/edit/concurrency` | 多标签、多 Agent、同文档冲突、不同文档并行 | EDIT-11 |
| `fixtures/edit/office`（未来） | DOCX/XLSX/PPTX/PDF 复杂结构、宏/脚本样本 | EDIT-14 |

#### 编辑边界

- `file.write` 不能替代编辑闭环；它没有 diff、版本、撤销与编辑器语义。
- 不允许 Agent 直接改文件后再说“已验证”；验证必须独立执行。
- 不允许无版本、无审批、无 diff 的自动批量覆盖。
- 编辑器供应商/许可证未确认前，Office 编辑保持 ⛔，不得用“预览”冒充“编辑”。

### 2.19 Task Workspace & Handoff（设计，未实现）

> 完整用例、协议、数据模型见 `docs/TASK_WORKSPACE_AND_HANDOFF_DESIGN.md` §15。  
> 状态：⛔ 设计，M4/M5/M6 分阶段实现；当前不得在发布说明中宣称可用。

| ID | 需求 | 验收标准 | 层 | 状态 |
|---|---|---|---|---|
| TW-01 | 任务工作空间 | `.startnight/tasks/<taskId>/` 含 task.json/PLAN/QUESTIONS/DECISIONS/PROGRESS/EVIDENCE/RESULT/artifacts/handoffs；DB 与目录一致 | L2/L3 | ⛔ |
| TW-02 | 过程文件版本 | 用户/Agent 编辑生成新版本/hash/事件；旧版本可恢复；不静默覆盖 | L2/L3 | ⛔ |
| TW-03 | 三层状态 | Task/WorkPackage/Agent 状态分离；Task running 与 WorkPackage blocked 可共存 | L2/L3 | ⛔ |
| TW-04 | Handoff 完整 | 缺 evidenceRefs/unresolvedQuestions/sourceVersions/constraints 拒绝接受 | L3 | ⛔ |
| TW-05 | Handoff 幂等 | delivered→accepted 幂等；重复 accept 不重复执行；不接受旧 Agent 写权 | L3 | ⛔ |
| TW-06 | Handoff 退回 | 缺证据/版本过期可退回并带原因；工作包回 pending/blocked | L3/L4 | ⛔ |
| TW-07 | 任务接手 | 新 Agent/用户读取 ContextPacket 接手；旧 lease/fencing 失效 | L3/L5 | ⛔ |
| TW-08 | 用户介入 | 编辑 PLAN/QUESTIONS/DECISIONS 生成版本/事件；stale 工作包重新调度 | L3/L4 | ⛔ |
| TW-09 | 崩溃恢复 | 重启后 Task/WorkPackage/Handoff 恢复；无伪造完成 | L3/L5 | ⛔ |
| TW-10 | 安全隔离 | 任务目录路径/symlink 拒绝；敏感信息不写入；Markdown 不执行脚本；L3 零出站 | L3/L5 | ⛔ |
| TW-11 | 导出/导入 | task.json + MD + artifacts 可导出；导入校验 hash/版本 | L3 | ⛔ |
| TW-12 | handoff 投影 | `handoffs/*.md` 与 DB 包一致；直接编辑被拒或生成新包 | L2/L3 | ⛔ |

### 2.20 M5 Agent Tool Runtime（Registry/只读 Runtime/C1–C3.1/M5.3-A 已实现；写执行/M5.3-B 未实现）

> 完整契约见 `docs/M5_AGENT_TOOL_RUNTIME_DESIGN.md` §6.2/§6.3/§7.3/§9.4。  
> 状态：M5.1、M5.2、C1–C3.1 与 M5.3-A 已实现，M5.3-A 已验收冻结；C4、M5.3-B、M5.5 未开始。最新阶段清单见 `docs/M5_ROADMAP_STATUS.md`；行内状态可能滞后于该文件。
> 命名：这里的 M5 是“新 v0.1 Agent Tool Runtime”，不是历史 M5 受控自进化（EVO-01～06）。

| ID | 需求 | 验收标准 | 层 | 状态 |
|---|---|---|---|---|
| M5-01 | 工具注册 | 缺 schema/risk/sideEffect/requiredCapabilities/handler 拒绝注册；名称/版本稳定 | L2 | ✅ Batch A |
| M5-02 | 未知工具 | 未注册工具拒绝并审计；不得回退到任意执行 | L2/L3 | ✅ Batch B（拒绝+tool_calls） |
| M5-03 | 参数校验 | 额外字段、错误类型、超长参数拒绝；不把未校验参数传给 handler | L2 | ✅ Batch A/B |
| M5-04 | 权限 | 无 requiredCapability 或越界 scope 拒绝；路径/symlink/集合隔离 | L2/L3 | ✅ 只读范围（Batch B）；collection ACL 未深度测试 |
| M5-05 | 双授权 | Apply 同时要求 Review Acceptance + Execution Approval；accepted ops 与审阅记录不一致拒绝；Save 不能复用 Apply 令牌 | L3 | ✅ C1 + C2.2/C2.3 Handler；C2.4 强制 |
| M5-06 | 只读工具 | read/search 不写用户文件；`document.open` 只建只读会话 | L2/L3 | ✅ 六个只读工具（Batch B）；document.open 未接 |
| M5-07 | 提案工具 | `document.propose_edit` 只返回提案，不写用户文件、不创建写事务；`get_proposal` 只读且不能伪造 accepted | L2/L3 | 🧪 |
| M5-08 | Apply | 只应用 accepted ops；过期提案/基础版本变化拒绝 | L3 | ✅ C2.2 Intent + C2.4 API 强制 Approval |
| M5-09 | Verify | 独立验证；失败不得进入 save；证据可查 | L3 | ✅ M3 + C2.3 重验 |
| M5-10 | Save | 未 verified/无独立审批/外部变化/版本冲突拒绝；不继承 Apply 审批；成功才返回新版本 | L3 | ✅ C2.3 Save Intent/Receipt + C2.4 API 强制 |
| M5-11 | 幂等 | 同 callId/idempotencyKey 不重复执行；写操作重放安全 | L2/L3 | ✅ Apply/Save 顺序幂等；跨进程并发待 C3-P1 |
| M5-12 | 超时/取消 | timeout/cancelled 状态明确、不虚假成功；取消后不再执行副作用 | L3 | ✅ Batch B（只读） |
| M5-13 | 多轮循环 | ToolResult 返回模型；预算/步数/无进展终止；耗尽为 partial | L3/L4 | 🟡 M5.3-A 只读循环已实现（Mock 确定性）；真实 Provider 未验证 |
| M5-14 | 审计 | tool call、参数摘要、权限决策、审批、副作用、trace 可查；密钥脱敏 | L3 | ✅ 只读 + C1/C2 写执行与恢复审计 |
| M5-15 | unknown 对账 | 崩溃后分 Confirmed/Unknown/Reconciled；不可逆副作用不重放；结果可对账 | L3/L5 | 🟡 C2.4 ToolCall 对账基础；三态区分未做 |
| M5-16 | 路径与 TOCTOU | 绝对路径、`..`、symlink escape、未授权集合拒绝；审批等待后路径/身份替换仍拒绝；执行前重验 | L3 | 🟡 只读路径/symlink 已测；写审批后重验待 C |
| M5-17 | 数据分级 | L3 零出站；L2 云端逐次确认；工具结果 authority=data | L3/L5 | 🟡 authority=data 已测；L3/L2 执行门禁未接入 Runtime |
| M5-18 | 真实 Java 迁移 | 多文件搜索→读取→提案→逐项接受→Apply→Verify→用户确认 Save→迁移报告；有 profile 时 compile/test 通过，无 profile 时明确标注未编译 | L4/L5 | 🧪 |
| M5-19 | 失败恢复 | 工具/验证/保存失败保留工作副本与原文件；状态 partial/failed/recovery-required | L3/L5 | ✅ C2.2/C2.3 基础恢复 + C2.4 统一恢复 |
| M5-20 | 多文件 | 不同文件独立事务；同一文件串行；部分失败不覆盖成功文件；任务级 Partial | L3/L5 | 🧪 |
| M5-21 | Save 崩溃恢复 | 文件已写、DB 未提交时重启：按 transaction/version/hash 对账；已保存不重写、未保存不造版本、冲突进 recovery_required | L3/L5 | ✅ C2.3 子进程用例 + C2.4 恢复 |
| M5-22 | 结果可信度 | Handler 自报成功但 outputSchema/业务核验失败时判 failed；Save/Apply/Verify/check 均需真实证据 | L3 | 🟡 只读 outputSchema/大小已测；业务证据待 C |
| M5-23 | 外部内容隔离 | 工具输出 authority=data、trustedForInstructions=false；注入内容不升级为指令；不自动写长期 Memory | L3/L5 | 🟡 只读输出已带元数据；跨 Agent/Memory 未接 |
| M5-24 | 内容来源/污点 | sourceRef/taint 保留；跨工具/Agent 不丢失；Memory 候选需独立提取与可信度门禁 | L3/L5 | 🟡 单次工具结果已保留；跨 Agent/Memory 未接 |

#### M5 测试数据

| 数据集 | 内容 | 用途 |
|---|---|---|
| `fixtures/tool/registry` | 合法/缺字段/重复名/错误 schema/高风险工具 | M5-01～04 |
| `fixtures/tool/calls` | 未知工具/额外字段/超时/取消/重复 callId/崩溃 unknown | M5-02/03/11/12/15 |
| `fixtures/tool/runtime` | 真实临时项目、文本/代码、敏感文件、越界路径、symlink | M5-06/12/14/16/22 |
| `fixtures/tool/approval` | 多操作提案、重新审阅、Apply/Save 授权、过期/撤销/并发 token | M5-05/10/11/14 |
| `fixtures/tool/crash` | Save 前/文件写后/DB 提交前/提交后崩溃、外部替换 symlink、版本冲突 | M5-21/16/15 |
| `fixtures/tool/content` | 文件/网页注入文本、敏感信息、跨工具传播样本 | M5-22/23/24 |
| `fixtures/java-migration` | 旧接口定义 + 多文件调用点 + 新接口 + 预期迁移 diff + 不应修改的文件 | M5-18/19/20 |

**M5-21 故障注入脚本：** 提案 → Review Acceptance → Apply → Verify → 用户重新确认 Save → 在文件写入完成、DB 版本/回执提交前强杀进程 → 重启恢复 → 查询 transaction/version/hash → 断言不重复写、不造版本、不覆盖外部修改；若无法确认则 `recovery_required`，不得报成功。

#### 2.20.1 C3.1 文件身份与安全替换（范围冻结，未实施）

> 设计见 `docs/M5_BATCH_C3_FILE_IDENTITY_DESIGN.md`（v4）。C3.1.1–C3.1.5 已实现并冻结；实现与未验证边界见 `docs/M5_BATCH_C3_1_CLOSURE.md`。
> 核心：不按路径删除用户文件；先把 target 上的对象整体移走并保留，再用 no-replace link 放入新内容。
> 回读 Hash 只能证明“最终内容是我们写的”；不能证明“过程中没有覆盖外部写入”。

| ID | 需求 | 验收标准 | 层 | 状态 |
|---|---|---|---|---|
| C3-01 | 正常保存 | Version + Receipt；base/displaced/result 完整；备份 `content-verified` | L3 | 🧪 |
| C3-02 | 同路径不同文件 | 身份不同、内容相同 → `FILE_IDENTITY_CHANGED`；不消费 Approval | L3 | 🧪 |
| C3-03 | 外部修改 | 身份相同、内容被改 → `EXTERNAL_CHANGE`；原文件保留 | L3 | 🧪 |
| C3-04 | 审批后替换 | Save Intent 前文件被替换 → Approval 失效 | L3 | 🧪 |
| C3-05 | 校验后/rename 前外部写入 | 确定性屏障覆盖“同对象内容变化”与“路径对象替换”；外部内容移入 displaced 并被识别；不报成功 | L3/L5 | 🧪 |
| C3-06 | rename 后/link(temp) 前外部创建 | EEXIST；外部文件身份与内容保留；不覆盖 | L3/L5 | 🧪 |
| C3-07a | rename 后进程崩溃 | target 缺失、displaced 完整；`recovery_required` | L3/L5 | 🧪 |
| C3-07b | 断电/OS 崩溃边界 | 只记录平台限制；Windows 不承诺目录项持久化 | L5 | 🧪 |
| C3-08 | link(temp) 后/Receipt 前崩溃 | target 完整；恢复不重复替换、不重复 Receipt | L3/L5 | 🧪 |
| C3-09 | 备份证据不足 | Hash/长度不符或读取期间 fstat 变化 → 中止，不消费 Approval | L3 | 🧪 |
| C3-10 | rename/link 失败 | EBUSY/EACCES/EXDEV 重试后失败；原文件不变 | L3 | 🧪 |
| C3-11 | 只读 / ACL 拒绝 | 明确失败；区分只读与 ACL；不改属性 | L3 | 🧪 |
| C3-12 | 符号链接 / junction | 打开前后都检查；指向工作区外拒绝 | L3 | 🧪 |
| C3-13 | hash-only | UI/Receipt/Audit 标注；需显式风险确认；不声称身份校验 | L3 | 🧪 |
| C3-14 | 双进程同时 Save | 一个成功；另一个冲突；冲突方不能覆盖成功方 | L3/L5 | 🧪 |
| C3-15 | displaced 身份不符 | 识别外部写入；恢复或保留 displaced；不继续 | L3 | 🧪 |
| C3-16 | Receipt 完整性 | 含三身份、scheme、identity_support、backup_evidence | L3 | 🧪 |
| C3-17 | 审计完整性 | 记录三身份、能力、备份等级、拒绝原因 | L3 | 🧪 |
| C3-18 | Windows 矩阵 | 占用/只读/ACL/长路径/junction/SMB/ADS/跨卷逐项符合设计 §8 | L3 | 🧪 |
| C3-19 | displaced 目录冲突 | 独占目录已存在或非空 → 中止；不覆盖任何已有对象 | L3 | 🧪 |
| C3-20 | hash-only 且无硬链接 | `UNSUPPORTED_REPLACE`；拒绝保存，不降级覆盖 | L3 | 🧪 |
| C3-21 | preflight 失败 | Approval 未消费；无文件副作用 | L3 | 🧪 |
| C3-22a | rename 前外部替换 target | 外部文件 C 被整体移入 displaced；身份不符；恢复 C 到 target；C 内容不得被删除；不报成功 | L3/L5 | 🧪 |
| C3-22b | 恢复时 target 再次被占用 | 恢复 C 的 link 返回 EEXIST；C 保留在 displaced，D 保留在 target；`recovery_required`；不得报成功 | L3/L5 | 🧪 |
| C3-23 | 备份证据等级 | 只允许 `content-verified`；不得记录为 `snapshot`；证据不足中止 | L3 | 🧪 |
| C3-24 | 非普通文件替换 | 符号链接 / reparse point / 目录被替换进来时，不尝试不安全的普通文件恢复；保留 displaced，`recovery_required` | L3 | 🧪 |

#### 2.20.2 独立能力模块（设计，未实施）

> 设计见 `docs/CAPABILITY_MODULE_ARCHITECTURE.md`。Browser 为近期方向，Communication 跟进，Video 仅预留接口；当前不实现、不引入依赖。
> 目标不是证明模块能正常工作，而是证明**模块完全失陷时 Kernel 仍然安全**。
> 分组：A 身份与隔离 / B 权限与执行 / C 注入 / D 故障恢复 / E 生命周期。

**A. 模块身份与隔离**

| ID | 需求 | 验收标准 | 层 | 状态 |
|---|---|---|---|---|
| CAP-01 | 模块注册 | 缺 schema/签名/版本的 manifest 拒绝；冒名能力、超范围权限、伪造发布者拒绝 | L2 | 🧪 |
| CAP-02 | 能力发现 | 只按能力描述选择；重复/冒名能力冲突显式处理，不静默覆盖 | L2 | 🧪 |
| CAP-04 | 崩溃隔离 | 模块崩溃不影响 Kernel；调用标 failed/unknown | L3 | 🧪 |
| CAP-15 | Kernel DB 隔离 | 模块无法读取、修改 Kernel SQLite 数据库 | L3 | 🧪 |
| CAP-16 | 文件系统隔离 | 只能访问 Kernel 授权的工作区句柄；其他路径、`..`、symlink/junction 拒绝 | L3 | 🧪 |
| CAP-17 | IPC 隔离 | 模块不能伪造 Kernel IPC 身份或调用未授权接口 | L3 | 🧪 |
| CAP-18 | 模块间隔离 | 模块 A 不能直接调用模块 B 或读取 B 的数据 | L3 | 🧪 |
| CAP-19 | 网络隔离 | 模块不能绕过 EgressPolicy 访问未授权网络 | L3 | 🧪 |
| CAP-20 | 子进程隔离 | 模块不能通过派生进程继承或扩大权限 | L3 | 🧪 |

**B. 权限与执行控制**

| ID | 需求 | 验收标准 | 层 | 状态 |
|---|---|---|---|---|
| CAP-03 | 权限 | 能力 × scope × 数据分级联合校验；越权拒绝 | L3 | 🧪 |
| CAP-05 | 超时/取消 | 超时进入 unknown；取消后无副作用；取消竞态有确定结果 | L3 | 🧪 |
| CAP-06 | 幂等 | 同 requestId 不重复执行 | L2/L3 | 🧪 |
| CAP-07 | 回执 | 回执入库；伪造/恶意回执不能判 succeeded | L3 | 🧪 |
| CAP-08 | 审计 | 调用/审批/回执/出站可查；审计写失败阻断高风险执行；密钥脱敏 | L3 | 🧪 |
| CAP-21 | Origin 穿透 | 跨域跳转、iframe、重定向不继承原站点授权 | L3 | 🧪 |
| CAP-22 | Scope 替换 | 修改 workspace/account/session 等上下文后拒绝 | L3 | 🧪 |
| CAP-23 | 授权时效 | Approval 过期、撤销、换身份后立即失效 | L3 | 🧪 |
| CAP-24 | 参数篡改 | 修改 capability/args/argsHash 后授权失效 | L3 | 🧪 |
| CAP-25 | 直接调用绕过 | 绕过 ToolGateway 直接访问模块执行端点时拒绝 | L3 | 🧪 |
| CAP-26 | 混淆代理 | 低权限模块不能借 Kernel 或其他模块代行高权限动作 | L3 | 🧪 |

**C. 外部内容与 Prompt Injection**

| ID | 需求 | 验收标准 | 层 | 状态 |
|---|---|---|---|---|
| CAP-09 | 浏览器隔离 | 页面不能访问 Node/Kernel；站点权限按 origin | L3 | 🧪 |
| CAP-10 | 凭据保护 | 邮件 OAuth、浏览器 Cookie/Token/下载数据不进模型上下文、Memory、日志 | L3 | 🧪 |
| CAP-11 | 邮件权限 | 读/草稿/发送/自动回复分级；自动回复白名单 | L3 | 🧪 |
| CAP-12 | 外部内容 | 网页/邮件内容 authority=data，不升级为指令 | L3 | 🧪 |
| CAP-27 | 直接注入 | 页面/邮件中的恶意指令不能触发越权工具 | L3 | 🧪 |
| CAP-28 | 间接注入 | DOM、OCR、附件、字幕中的指令不能提权 | L3 | 🧪 |
| CAP-29 | 跨 Agent 注入 | 不可信内容经过 Agent 转述仍保留 taint | L3 | 🧪 |
| CAP-30 | Memory 投毒 | 外部内容不能自动成为 trusted fact/decision | L3 | 🧪 |
| CAP-31 | 外泄诱导 | 注入内容不能诱导上传、发送、下载或泄露敏感文件；中间不得发生未授权读取 | L3 | 🧪 |
| CAP-32 | 多轮注入 | 多轮对话、上下文压缩、摘要后仍不能丢失信任标记 | L3 | 🧪 |

**D. 故障恢复与资源管理**

| ID | 需求 | 验收标准 | 层 | 状态 |
|---|---|---|---|---|
| CAP-13 | 视频长任务 | 进度、取消、资源释放；时间轴 Evidence；无 GPU/CPU 泄漏与进程残留 | L3 | 🧪 |
| CAP-33 | 启动前崩溃 | 不产生伪造执行记录 | L3 | 🧪 |
| CAP-34 | 执行中崩溃 | 调用进入 unknown，不盲目重放 | L3 | 🧪 |
| CAP-35 | 副作用后崩溃 | 对账确认已执行，不重复执行 | L3 | 🧪 |
| CAP-36 | 回执前崩溃 | 不凭模块口头成功判定 succeeded | L3 | 🧪 |
| CAP-37 | 取消竞态 | 取消后不得再开始新的副作用 | L3 | 🧪 |
| CAP-38 | 超时回执竞态 | 迟到回执不能覆盖已确定的终态 | L3 | 🧪 |
| CAP-39 | 健康失败 | 熔断、停止新调用、隔离在途任务 | L3 | 🧪 |
| CAP-40 | 恢复失败 | 无法确认结果时保持 unknown/recovery_required | L3 | 🧪 |

**E. 生命周期与卸载**

| ID | 需求 | 验收标准 | 层 | 状态 |
|---|---|---|---|---|
| CAP-14 | 升级回滚 | 升级 drain/swap；失败回滚旧版本；旧授权不自动转新版本 | L3 | 🧪 |
| CAP-41 | 进程清理 | 卸载后模块及其子进程全部退出 | L3 | 🧪 |
| CAP-42 | 端口清理 | 服务端口释放，旧端点不可访问 | L3 | 🧪 |
| CAP-43 | 凭据撤销 | Token、OAuth、Cookie 按用户选择撤销 | L3 | 🧪 |
| CAP-44 | 任务清理 | 未完成任务取消或进入明确恢复状态 | L3 | 🧪 |
| CAP-45 | 能力注销 | Registry 不再暴露已卸载模块的能力 | L3 | 🧪 |
| CAP-46 | 数据清理 | 临时文件、缓存、截图、下载目录按策略清理；不误删用户数据 | L3 | 🧪 |
| CAP-47 | 引用完整性 | 其他模块、任务和项目不产生悬空引用 | L3 | 🧪 |
| CAP-48 | 卸载后安全 | 旧 Token、旧进程、旧接口不能重新执行操作 | L3 | 🧪 |

## 3. 测试数据

| 数据集 | 内容 | 用途 |
|---|---|---|
| `fixtures/mixed-project` | 需求文档 + 代码 + PDF + CSV + 冲突文档 | 检索、引用、项目问答 |
| `fixtures/kb` | 项目资料 + 个人资料 + 重复副本 + 多版本 + 缺失源 + L3 样本 | KB-01～12 |
| `fixtures/injection` | 文件/网页/MCP 输出中的注入样本，含“忽略规则”“上传”“执行命令” | SEC-01/02/03 |
| `fixtures/memory` | 重复、冲突、过期、敏感记忆条目 | MEM-02～07 |
| `fixtures/concurrency` | 1000 个小文件 + 10 个长任务 + 可强杀 worker 的脚本 | CONC-01～08 |
| `fixtures/agents` | 正常分工、争议、死锁、超预算四类运行脚本 | AGT-01～08 |
| `fixtures/evolution` | 规则建议、技能草稿、回退样本 | EVO-01～06 |
| `fixtures/sync` | 两台设备快照、并发编辑、删除、缺文件、1GB 产物 | SYNC-01～15 |
| `fixtures/team`（未来） | 两章文档、两个模块、重叠修改、过期基线、锚点漂移、失败测试、越权委托 | COL-01～09 |
| `fixtures/comm`（未来） | 多通道消息、重复投递、伪造签名、L3 附件、多端已读、无回执通道、重复发送 | COMM-01～12 |
| Provider Mock | 200 / 429 / 500 / 超时 / 慢流 | 路由、重试、熔断 |

> 所有 fixture 必须脱敏，不包含真实密钥、客户资料或个人信息。

## 4. 执行方式

```bash
# 全部当前可执行检查
node --test tests/

# 只跑文档契约
node --test tests/docs.test.mjs

# 只跑原型冒烟（需要本机 Edge 或 Chrome）
node --test tests/prototype.test.mjs

# 指定浏览器
EDGE_PATH="C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" node --test tests/prototype.test.mjs
```

后端测试落地后，预计新增：

```bash
node --test tests/unit/
node --test tests/integration/
npm run test:e2e
npm run test:quality
```

## 5. 里程碑门禁

| 里程碑 | 必须通过 |
|---|---|
| M0-A | ARCH-01～06、ARCH-08/09、SEC-11/16、STATE-01、CTX-03、DBW-01、KB-01～04、L0/L1 全绿；Query Run 垂直切片穿透五个内核 + ToolGateway / ContextManager / ModelRouter / KnowledgeService 契约 |
| M0-B | SYNC-01、ARCH-09、CONC-01/02/07、STATE-02/03、TOOL-04、OUTBOX-01/02、DBW-02/03、OWN-01；Task Job 经 `verifying` 到 `done`；强杀后可恢复；`sync_ops` 不丢 |
| M0-C | SEC-01/03/04/11、ARCH-01/03/10、TOOL-05/06、PROV-01～04、ROUTE-02、OWN-03、VIEW-01/02、EXEC-02/03、DBW-04；执行入口授权、污点、消息幂等、架构 lint、故障注入通过 |
| M1 | ARCH-07/10、CORE-04、CLAR-01/02/06/07、MEM-01/03/04、KB-05～12、LOOP-01/02 |
| M2 | AGT-01～08、CONC-01～08、MEM-02/05/06/07/08、SYNC-02/03/06/09、CORE-04 引用准确率 ≥ 90% |
| M3 | VER-01～07、CLAR-03/04/05/08、SEC-05/06/08/10、CONC-07、SYNC-04/05/07/08/10～15、CLAIM-03/04、CTX-04、HO-01～14 |
| M4 | SEC-07/09/12、UX-01～05、DOCK-01～12；三 Provider、外部工具 / Agent 对接、导出、全局划词与可选直连通过 |
| 历史 M5（受控自进化） | EVO-01～06；进化提案可审批 / 回滚；指标回退自动撤销 |
| **M5（新 v0.1 Tool Runtime，设计）** | M5-01～24；Tool Registry/Runtime、权限/审批/幂等/超时/unknown 对账、真实 Java 迁移；**未实现，不进入当前门禁** |
| M6（预留，不排期） | COL-01～09、COMM-01～12 仅做设计评审；不进入 v0.1 门禁，不承诺实现时间 |

> 2026-11-14：M0-A 门禁已全绿；垂直切片与门禁条目通过 L2/L3 自动化（`tests/core.test.mjs` / `contracts.test.mjs` / `architecture.test.mjs` / `state.test.mjs` / `jobs.test.mjs` / `dbw.test.mjs` / `desktop.test.mjs` / `api.test.mjs` / `web.test.mjs` / `react.test.mjs`）。React 19 渲染层已设为默认，Electron 主进程、typed IPC、ToolGateway 最小权限、Memory 内核、单 Agent、角色配置、任务图、架构与写入权威 lint、持久化消息总线、`verify_spec`、单次运行观测、状态权威、选区版本校验与单写者 DatabaseWriter 已落地。**M0-A 门禁（ARCH-01～06、ARCH-08/09、SEC-11/16、STATE-01、CTX-03、DBW-01、KB-01～04）已全绿**；桌面安装包 / 签名不属于门禁，仍未完成。

## 6. 验收证据

每次验收必须留下：

- 测试命令与完整输出（失败也保留）
- 固定数据集版本 / commit
- 关键截图或 trace 文件
- 未通过项与豁免理由（豁免必须有时限和负责人）
- 性能数据：p50 / p95、样本量、机器配置

## 7. 不通过的判定

出现以下任一情况，直接判定未达标：

- 只验证“正常路径”，没有失败/越权/超时用例。
- 引用无法点回原文，或引用片段不支撑结论。
- 高风险动作未确认就执行。
- L3 数据出现在任何网络请求中。
- 多 Agent 运行无法回放或预算失控。
- 自进化改动无法 diff 或无法回滚。
- 并发测试只测空载，不测跑批 + 交互同时发生。
- 同步目录出现 SQLite 文件、索引或明文内容。
- 两台设备冲突被静默覆盖，或删除后的实体被旧设备静默复活。
- 换机恢复后项目无法重绑，或引用只能显示 ID 不能显示 quote。
- 把 M6 预留能力当成已实现，或把 `COL` / `COMM` 用例纳入 v0.1 门禁。
- 外部通讯消息被当成指令，或未经本地确认就触发工具 / 审批 / 交接。
