# NEXT — 交接备忘（2026-11-14）

> 这是给“换一台机器继续干”的交接说明，不是产品文档。看完即可删。

## 当前状态

- 交付物：**设计文档 + 交互原型 + M0-A 最小运行时**。
- M0-A 垂直切片已跑通：**打开资料 → 提问 → 带引用回答 → 逐字验证 → Trace 落库**。
- 运行时零依赖，使用 Node 24 内置 `node:sqlite` + FTS5；本机 Ollama 可用 `qwen3:30b-a3b` / `deepseek-r1:32b`，也有离线 Mock。
- 有一个零依赖本地 Web 工作台：`npm start` → `http://127.0.0.1:4173`。界面按 PRD §5.1 与 `prototype/` 还原为三栏 + 状态栏 + 任务抽屉；不是简化版聊天页。
- 索引在 Worker 中后台执行，HTTP/UI 不被阻塞；进度写入任务抽屉。
- 已落地四个显式契约：ToolGateway（白名单/路径/写审批/外网关闭/审计）、ContextManager（预算裁剪）、ModelRouter（本地路由/云端拒绝）、KnowledgeService（项目集合）；MessageBus 发布 Run/Step 事件。
- 后台索引支持取消；1000 文件混合项目（md/代码/CSV/文本）首次索引、取消恢复、单文件增量、带引用提问全流程约 2.5s。
- 会话恢复：刷新/重启后从 Run 日志恢复最近对话；「新会话」按时间戳切分。
- Memory 内核：显式写入、去重、冲突链接、启用/忽略/归档、检索注入、JSONL 导出；隐私模式拒绝疑似密钥。
- 单 Agent：`AgentRuntime` 记录 `agent_runs` 与预算，复用 Knowledge / Context / Model / Verifier 契约。
- Electron 45 桌面壳：主进程启动本地服务，`contextIsolation + sandbox`，preload 只暴露 `getInfo` / `chooseFolder` / 最小化 / 最大化 / 关闭；原生文件夹选择已接。渲染层仍是现有工作台代码，React 迁移未做。
- 流式回答：`POST /api/ask/stream` SSE，Ollama / Mock 都支持；可中途停止（Run 标 cancelled）；真实 `qwen3:30b-a3b` 已验证。
- 追问会携带最近 6 轮历史；项目规则可在界面编辑并注入 System Prompt。
- KB-01 补齐：1000 文件含 PDF（50 个 / 2 页）后台索引、PDF 页码引用、浏览器端文件树 30s 内可用、索引期间 UI 可交互。
- 索引任务写入 `jobs` 表；服务重启后遗留 running 任务标为 interrupted。注意：进度只在内存，避免与 Worker 事务争锁。
- 文件监听：打开项目后自动监听源文件改动，防抖后触发增量索引；忽略 `.git` / `node_modules` / `.startnight` / 编辑器临时文件。UI 每 8 秒静默刷新以感知后台任务。
- 回答操作新增「记住」，把回答填入记忆对话框，由用户确认后保存；对话里输入「记住：…」可直接写入记忆，不调用模型。
- 代码预览带轻量语法高亮；桌面端有原生菜单、快捷键与单实例锁。
- 命令面板支持全项目正文搜索（`GET /api/search`），命中片段可直接跳到原文行。
- 项目导出/导入：规则、记忆、Run 轨迹、文档清单；默认排除敏感记忆与绝对路径，导入去重。CLI：`export` / `import`。
- 打开项目对话框记录最近 8 个项目；「未找到」提供换关键词/项目范围/更新索引三个快捷动作。
- 安全层：PolicyEngine / EgressPolicy 显式化；文件证据带 `authority=file`、`trust=untrusted-content`；注入检测（忽略指令/上传密钥/执行命令）降权 30% 并在 Prompt/UI 标注。
- React 19 + TypeScript + Vite 渲染层已落地并设为默认 `/`；旧渲染层保留在 `/legacy`。`npm start` / `npm run desktop` 会先构建渲染层。
- 架构与验证：ARCH-01 边界 lint、ARCH-03 持久化消息总线、ARCH-08 `verify_spec` 已落地；`npm run arch:lint` 可单独检查。
- 状态与选区：STATE-01 状态转换权威（Run / AgentRun / Job / ToolCall / Memory + lint）、CTX-03 文件 hash/mtime 选区失效返回 409 已落地。
- 可观测与写入权威：ARCH-06 记忆/实体写入 lint、ARCH-09 `/api/observability` 聚合视图已落地，Trace 弹窗展示 Agent 预算、总线事件与使用的记忆。
- 角色与任务图：ARCH-04 角色配置（`roles.js`）与 ARCH-05 任务图（`job-service.js`，依赖/级联取消/超时/幂等）已落地，索引任务复用 Job 生命周期。
- 单写者：`project-store` 每项目复用一个连接；索引 Worker 只解析，片段 IPC 回主进程写入。**M0-A 门禁已全绿**。
- M0-B：`schema_migrations` 正式迁移；启动时把遗留 running 的 Run / Agent Run / Job 标为中断；事务 Outbox（`run.finished` 与 Run 状态同事务、顺序投递、失败重试、崩溃补发）。
- 同步就绪写入：`sync_ops` 与记忆写入同事务（SYNC-01 记忆实体）；失败回滚、`seq` 单调。
- 写入调度：`write-scheduler` 每项目串行执行，interaction 通道优先并记录排队/执行 p95；索引任务写入全部经后台通道。
- 通道调度：`lane-scheduler` 限制 index=1、batch=2，interaction 即时执行；交互进行中不接纳新的索引任务。
- 设备同步：`sync-service` 单项目快照 + digest 校验 + 幂等导入，保留实体 id 以便两端 hash 对齐。
- M4 Provider 配置：本机 `~/.startnight/providers.json`（0600）支持多个 profile、默认选择、编辑/删除、密钥脱敏；API Key/Auth Token 用 AES-256-GCM 加密，主密钥单独存 `provider.key`（0600，可用 `STARTNIGHT_PROVIDER_KEY` 注入）；环境变量作为只读 profile 兜底；设置页首次使用自动打开配置。
- M4 Provider：DeepSeek 已接通（Anthropic 兼容端点，Bearer；OpenAI 兼容直连需 `DEEPSEEK_API_KEY`）；Anthropic 与 OpenAI 兼容均用原生 fetch（无新增依赖），请求/响应/SSE/错误码在 `src/core/providers/` 隔离；`ModelRouter` 支持三 Provider + Mock，云端需显式配置，L2 需确认、L3 拒绝；设置页可选 Provider。
- 运维：`GET /api/health` 返回版本、迁移版本、Provider 配置、LAN 状态；`server.shutdown()`/SIGINT/SIGTERM 终止流式运行、索引 Worker、局域网监听并释放数据库连接。
- 任务/待办：Job 支持 queued/paused/running/retry 与 state_version 冲突；待办/提醒 API 与 UI，错过提醒聚合；ToolGateway 异步审批 submit/resume；执行状态映射；Docking ownership 校验与设置页所有权展示。
- M5 进化：`evolution_proposals` + `EvolutionService`；提案必须有来源样本/diff/回归评测；低风险可自动部署并可回滚，中高风险必须批准；shadow 指标回退 >5% 自动回滚；UI「受控自进化」中心。
- 语义检索：`createEmbedder` 支持 hash / Ollama bge-m3 / OpenAI-compatible embeddings；查询时懒嵌入缺失 chunk，BM25 + 向量混合，无 FTS 命中可按语义阈值召回；embedding 失败自动回退哈希向量。
- M4 XLSX 预览：原生 ZIP/XML 解析首个工作表为 CSV 表格，`/api/file` 返回 `type=table`，不引入 xlsx 依赖。
- M4 局域网直连：`npm run start:lan` 额外监听 0.0.0.0（端口+1），只开放 `/api/sync/*` + `/api/lan/ping`，要求 Bearer 令牌；令牌存 `~/.startnight/lan-token`（0600），本地设置页可查看/复制；默认仍只监听 loopback。
- M4 导出：新增 `/api/export/markdown` 与「导出 Markdown 报告」，规则/记忆/会话/文档可直接在任意编辑器打开；JSON 仍用于往返。
- M4 全局划词：桌面端 `Ctrl+Shift+Space` 读取系统剪贴板文本并带入输入框（剪贴板是显式交接点，不读屏、不注入其他应用）；浏览器端保留划词工具条。
- M4 对接 UI：工作台「对接中心」支持注册、能力卡、验证/协商/授权/撤销、L2 确认与测试调用；错误消息按 429/超时/审批/出站/队列满给建议。
- M4 对接：DockingService 生命周期、能力卡、最小授权/有效期/撤销、L2 逐次确认与 L3 零出站、外部内容 authority=data、隐式交接拒绝、工作区只同步/交接、外部记忆候选；`GET/POST /api/docks`。
- M3 验证与同步：Job 验收失败可 `requestRepair` 重试、任务详情显示验收项、验收证据随任务导出、partial 不进 done；最近 7 天/单实体（run/job 依赖闭包）同步；冲突写入 `sync_conflicts`，默认不覆盖，`remote-wins` 才覆盖。
- M3 安全与验证：L2 出站逐次审批、Prompt/工具审计密钥脱敏、审计 hash 链启动校验与导出、Kill switch 撤销审批/终止运行、Job `verify_spec` 类型化验收、claim 四类型与推断标注、交接 context contentHash 校验。
- M2 多 Agent 与并发：Supervisor + Researcher + Reviewer 受控拓扑，结构化消息 Schema/密钥拒绝、黑板乐观锁、预算（3 专家 / 8 轮 / 50 消息 / 12 工具）、Reviewer challenge 与最多 2 轮仲裁、等待图死锁检测、污点保真、工具不直连 lint、角色最小能力；Provider 统一限流/退避/熔断；100 并发写入单写者；1000 队列上限；memory scope/session/敏感隔离与自动提取；无索引同步包与断网幂等续传；引用准确率 fixture ≥90%。`POST /api/agents/run` / `GET /api/agents/trace`。
- M1 记忆与交互：本地混合检索（BM25 + 本地向量）、claim 三态、澄清卡（歧义/高风险/已知规则不问，最多连续 2 次）、集合隔离与跨集合检索、重复内容折叠、版本优先最新、冲突并列、源删除/更新后的引用与记忆失效、manifest 重建校验、egress_log、loop_event 与预算 partial、澄清卡持久化恢复。
- M0-C 安全：审批令牌绑定 callId/argsHash/身份/设备/有效期；写操作前拒绝越界与符号链接；不可信来源不能自动提升为 fact/decision，taint 随记忆 / 同步 / 交接传播；总线事件按 event_key 幂等；ExecutionView 暴露缺口与待收敛；工具 unknown 结果先对账；通道/写入队列有上限与公平调度。
- 所有权：项目 lease + fencing token；冻结 / ticket / 接受 / 过期 / release / 重复 accept 幂等（OWN-02）；离线交接 `POST /api/handoff/export` 冻结源并出 ticket，目标 `POST /api/import` 先 accept 再导入；ToolGateway 的 `file.write` / `net.fetch` 执行前校验 fencing（OWN-01/03 工具入口）。
- 检查点续跑：Step 保存 evidence/prompt 检查点；模型失败或中断后 `POST /api/resume` 可从检查点恢复，Trace 弹窗有「从检查点恢复」。
- 完成门禁：Job 只能 `running → verifying → done`；无 `verification` 记录拒绝完成，验收失败标 `partial` / `failed`；索引任务按覆盖率与解析错误生成验收记录，重启时 `verifying` 任务回收为 `interrupted`（VER-01/03 基础）。
- 写入幂等：`requestId` 重试返回首次结果，不重复写；记忆 API 已接入（DBW-03）。
- 测试：`npm test` → **178/178 通过**（文档 18 + 原型 5 + 核心 7 + 契约 15 + 安全 5 + 架构 2 + 状态 3 + 任务图 1 + DBW 4 + 通道 4 + 迁移恢复 1 + Outbox 1 + 同步 3 + 所有权 2 + 交接 3 + M0-C 9 + 执行视图 1 + 故障注入 2 + M1 15 + M2 15 + M3 20 + M4 19 + M5 2 + 语义 2 + 任务/待办/审批 7 + 运维 2 + 续跑 2 + 项目迁移 1 + 桌面 3 + 规模 2 + 监听 2 + HTTP 1 + Web 1 + React 1）。
- **v1.4 已合并 gpt1.4 / gemini1.4 评审并冻结**：不新增功能、不另开 v1.5、代码库不为 M6 建空表或空接口。
- 实现基线仍是 **v1.3**（`docs/KERNEL_ARCHITECTURE_V1.3.md`），v1.4 只做 M6 预留。

## 已经落地

```text
src/core/db.js         项目 / files / chunks / runs / steps / citations
src/core/text.js       归一化、分片、中文 token/bigram、短语抽取
src/core/indexer.js    文件夹扫描、增量哈希、md/txt/code/csv/pdf、FTS 写入
src/core/index-worker.js 后台索引 Worker：进度回传，不阻塞 HTTP
src/core/retrieval.js  BM25 + 短语/权威度重排 + 重叠去重
src/core/prompt.js     只允许引用 [E1] 的强约束 Prompt
src/core/citations.js  [E1] / [E1、E2] / [文件:行] 引用展开
src/core/verifier.js   引用存在性 + quote 逐字定位
src/core/trace.js      Run / Step / Citation 持久化与回放
src/core/provider.js   Ollama /api/chat + Mock
src/core/model-router.js 本地/Mock 路由、云端拒绝、隐私校验
src/core/context-manager.js 证据/规则/历史预算与 Prompt 组装
src/core/knowledge-service.js 项目集合：索引/检索/文档/受控原文
src/core/tool-gateway.js 白名单、路径限制、写审批、外网关闭、tool_calls 审计
src/core/policy-engine.js PolicyEngine / EgressPolicy
src/core/provenance.js 来源、信任、分级、authority
src/core/injection.js 指令性文本检测与降权依据
src/core/project-watcher.js 文件监听与防抖
src/core/message-bus.js Run/Step 生命周期事件
src/core/session-service.js Interaction：按 Run 日志恢复会话
src/core/memory-service.js Memory：显式记忆、去重、冲突、检索、导出
src/core/agent-runtime.js 单 Agent：预算、agent_runs、契约编排
src/core/runtime.js    提问垂直切片编排
src/cli.js             index / ask / runs / trace / doctor
src/server.js          本地 HTTP API + 静态外壳
renderer/              React 19 + TypeScript + Vite：三栏、预览、流式对话、记忆/规则/设置、搜索
src/web/               旧渲染层与共享样式；React 构建输出在 src/web/react/（gitignored）
desktop/main.js        Electron 主进程：本地服务 + 窗口 + typed IPC
desktop/preload.cjs    最小 contextBridge（getInfo / chooseFolder）
desktop/ipc.js         IPC 纯函数：文件夹归一化、origin 校验、应用信息
desktop/ipc.d.ts       window.startnight 类型声明
```

关键行为：

- 中文索引采用「整段 + 单字 + bigram」，查询优先多字词，避免「的/在」假命中。
- 检索后按问题短语、文档权威度重排；测试/示例/原型降权，同文件重叠片段去重。
- 回答中的 `[E1]` 会展开成 `[文件:行号/页码]`，并在 Citation 表落库。
- Verifier 检查引用在证据包中、quote 能在原文逐字找到；不通过会标 `partial` / `failed`。
- 无证据时不调用模型，直接返回「未找到」。
- 原文回跳校验路径必须位于项目目录内；HTTP 只监听 `127.0.0.1`。
- 原文读取统一经过 ToolGateway，写入默认拒绝、启用后需审批令牌，外部网络默认关闭；调用写入 `tool_calls`。
- 云端 Provider 在 M0-A 明确拒绝，不静默回退；Mock 完全离线。
- 未找到时回答会列出检索范围与检索词（KB-04 的最小实现）。
- 索引可取消；已提交文件保留，下次索引继续。1000 文件规模测试覆盖率 100%、错误 0。
- 刷新页面会从 Run 日志恢复最近会话；历史不会被「新会话」删除，只按时间戳隐藏。
- 项目记忆可在命令面板打开；回答会显示「本次使用记忆」；疑似密钥直接拒绝写入。
- `AgentRuntime` 每次回答记录 `agent_runs`（状态、步骤数、记忆数、预算）。
- 回答默认走 SSE 流式；最终仍做引用展开、逐字核验与 Trace。浏览器 UI 会先增量显示 token，结束后替换为带引用的最终版；发送按钮在生成中变为停止。
- 项目规则、记忆、索引任务都落在项目 `.startnight/` 下，可随项目迁移。
- 进度更新不写数据库（只写内存），否则会与 Worker 的逐文件事务争锁；任务开始/结束/取消才落库。
- 桌面端 `npm install && npm run desktop`；Electron 45 / Node 24，窗口加载随机 loopback 端口；渲染进程无 Node 权限。
- Electron 33 的 Node 20 没有 `node:sqlite`，因此升级到 45；架构契约不变。
- 打开项目默认只读并自动后台索引；对话范围支持项目 / 当前文件；划词可直接问 AI / 解释 / 翻译 / 总结。
- 预览支持 Markdown、代码/文本行号、CSV、PDF 文本页；引用回跳高亮对应行或页。

## 回家后怎么跑

```bash
node -v          # 需要 Node 24+（node:sqlite / FTS5）
npm test         # 不需要 npm install，没有运行时依赖
npm run doctor   # 检查 FTS5 与 Ollama
npm start        # 本地 Web：http://127.0.0.1:4173
npm install      # 仅桌面壳需要：安装 Electron 45
npm run desktop  # Electron 窗口
```

CLI：

```bash
npm run index -- .
npm run ask -- . "StartNight 的五个内核是什么？" --mock
npm run ask -- . "支付回调怎么验签？" --model qwen3:30b-a3b
npm run runs -- .
node --no-warnings src/cli.js trace <runId> .
```

- 原型直接双击 `prototype/index.html`，或跑 `npm run test:prototype`。
- 浏览器不在默认路径时，用 `EDGE_PATH` 指定。
- 测试全部使用相对路径 / 系统临时目录，换盘符、换用户名不受影响。
- `.startnight/` 是本机索引与运行记录，已 gitignore；删掉即可全量重建。

## v0.1 产品化（功能已冻结）

> 逐项发布门禁：`docs/V0_1_RELEASE_CHECKLIST.md`。`npm test` 通过不是发布完成的充分条件。

1. 契约对齐：个人集合默认不检索/不导出、云端默认不自动选择、embedding 默认关闭、源文件默认不同步。
2. 真实环境验证：真实模型、1000 文件真实项目、1GB 传输、bge-m3、故障注入。
3. 发布工程：安装包、签名、自动更新、数据库备份恢复、清理滞后文档。

## 下一步（按优先级）

1. **M0-A 收口**
   - 桌面安装包 / 自动更新 / 签名（便携版已通过启动验证）；M0-A 门禁已完成，转入 M0-B。
   - 完整 Interaction 状态机（澄清、断线续传）属于 M1；自动记忆提取与会话摘要同理。
   - 后台索引已落地（Worker + 进度 + 抽屉 + 取消）；1000 文件规模测试已通过，但样本不含 PDF，UI 端 30 秒计时未做。
   - KB-01～04 验收：增量 <5s 与 KB-04 已通过；补 PDF 样本与 UI 计时后可将 KB-01 标绿。
2. **M0-B 可靠性：已完成**。DatabaseWriter（DBW-01/02）、Job 状态机与 `verifying → done` 门禁、迁移/恢复、Outbox、`sync_ops`、所有权 ticket / 离线交接、Run 检查点续跑、写入幂等、交互优先与 Lane 调度、设备间全量/按项目同步均已落地。OWN-03 的 DockingService 属 M6，尚无对应实现。
3. **M0-C 安全封口：基本完成**。已落地：执行入口授权（审批绑定身份/设备/参数/有效期、符号链接越界拒绝）、污点传播（消息 / 记忆 / 同步包 / 交接包 + 不可信来源禁止自升 fact/decision）、消息幂等（bus event key 去重）、Provider/插件架构 lint、ExecutionView 缺口检测、unknown 工具对账、公平调度与背压、故障注入测试。OWN-03 的 DockingService 属 M6；ARCH-10 目前以 lint + 可选能力缺席测试保证，未引入插件运行时。
4. **M1/M2：基本完成**。M1 已落地混合检索、claim 三态、知识库集合/去重/版本/删除/冲突/manifest/egress、澄清与高风险阻塞、会话恢复、loop 事件与预算 partial、默认假设/疲劳、memory JSONL 往返。M2 已落地多 Agent 受控拓扑、预算/仲裁/污点/死锁、Provider 限流、并发写入、scope 隔离与准确率抽检。**M3 已全部收口**。M4 已落地 Docking、UX-02/03；语义向量已支持：`STARTNIGHT_EMBEDDING=ollama` + `STARTNIGHT_EMBEDDING_MODEL=bge-m3`（或 `openai`），懒嵌入、向量-only 召回，失败回退哈希向量。M5 受控自进化已完成（提案完整性、低风险自动+UI 撤销、中高风险审批、shadow >5% 回退、安全对象不可进化）。M6 多人协作/通讯只保留契约与占位，不实装。，以及 KB-03 1000 文件全量抽检与语义向量升级。

## 尚未完成 / 有意不做

- 桌面安装包 / 自动更新 / 签名（便携版已可用：`npm run dist`）。
- 完整 Interaction 状态机、自动记忆提取、多 Agent 拓扑。
- 向量检索、OCR、Office 解析、1000 文件样本中的 PDF 与 UI 端计时。
- 完整 PolicyEngine（M0-C）、外部工具对接、云端 Provider。
- 记忆、并发、多 Agent、自进化、安全、交接、对接：只有契约与验收用例，未实现。
- 多人协作、通讯中枢：仅文档预留，验收状态 ⚪，不排期。
- 当前 Web 外壳没有鉴权；只监听 loopback，定位为本地开发/体验壳，不是最终分发形态。
