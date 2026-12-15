# StartNight

> **开发原则（2026-11-20）**：产品能力优先，先跑通真实链路，再判断是否改代码；每个阶段必须回答“用户实际新增了什么能使用的能力”。详见 [`docs/DEVELOPMENT_PRINCIPLES.md`](docs/DEVELOPMENT_PRINCIPLES.md)。  
> **产品方向（2026-11-15）**：StartNight 定位为 **Personal AI Workspace · 万能 AI Agent 工作台**。统一工作台要覆盖“文件 → 记忆 → Agent → 任务”，并支持“打开 → 理解 → 修改 → 验证 → 保存”的编辑闭环。产品愿景见 [`docs/PRODUCT_VISION.md`](docs/PRODUCT_VISION.md)，需求见 [`docs/PRD.md`](docs/PRD.md)，技术设计见 [`docs/TECH_DESIGN.md`](docs/TECH_DESIGN.md)。  
> **当前代码状态**：仓库仍是 Kernel First 的 M0 产品化基线，已实现索引、问答、引用验证、任务、同步、更新和只读预览；**M1–M4 的文本编辑、AI 修改提案、Diff 审阅、独立验证、保存与版本已实现**；**M5.1 Tool Registry、M5.2 只读 Tool Runtime、C1 双授权与 C2.2 Apply Intent 已实现；Save/Recovery/M5.3 Tool Calling 仅设计**（[`docs/M5_AGENT_TOOL_RUNTIME_DESIGN.md`](docs/M5_AGENT_TOOL_RUNTIME_DESIGN.md)）；Office/PDF/图片编辑、Task Workspace/Handoff 尚未实现。旧 v0.1 功能冻结与发布门禁仅适用于当前只读基线，不代表新 v0.1 目标已完成。历史设计与验证记录：`docs/V0_1_FREEZE.md`、`docs/V0_1_RELEASE_CHECKLIST.md`、`docs/B3_NSIS_E2E_REPORT.md`。
>
> **实现状态校准（2026-12-15）**：`agent-tool-loop.js`、`runToolLoop()`、Provider Tool Adapter、多轮工具循环与审批 checkpoint 源码已落地；工具路径 Work Verification 已实现（`work-verification.js`），按交付事务逐个验证，`agent_runs.technical_verification` 与 `agent_run_acceptances` 分别持久化；流式工具循环仍未完成。P0 已新增 `agent_tool_observations`、`agent_run_acceptances`、`agent_runs.outcome/verification`，并修复 `document.verify_edit` 的独立复读。MessageBus outbox 采用至少一次投递；有副作用订阅者必须基于 `event.eventId` 幂等消费（`createIdempotentConsumer` 仅支持同步 Handler，AsyncFunction 在调用前拒绝）。P1 最小经验切片已落地：不可变 Episode 快照与哈希、统一经验领域表（Episode / 经验 / 版本 / Claim / 证据 / 关系 / 分阶段 Usage / 事件）与迁移 63 旧库映射、Candidate 提炼与代码校验、迟到验收证据、Verified/Accepted 检索、Runtime 上下文注入与分阶段使用记录；未实现类比迁移、冲突治理、权重训练。上面旧段落中的“M5.3 仅设计”“记忆自动提取未实现”是历史描述，以本校准为准。

本地优先、证据优先、模型无关、可扩展、用户掌控的 AI 工作台。以文件为工作落点，以证据链为信任层，以 Agent 与任务队列为执行层；AI 修改必须可预览、可审批、可撤销、可恢复。

当前仓库包含三部分：

- **产品设计文档**：愿景、PRD、技术设计、Kernel First 架构、知识库架构、竞品分析与验收矩阵。
- **可点击交互原型**：纯静态 HTML/JS，覆盖读、问、做、记的既有交互；编辑工作台仍待实现。
- **M0 产品化基线**：Node 24 + 内置 SQLite FTS5 + Ollama/Mock + React 工作台 + Electron 外壳。已落地索引、问答、引用核验、Trace、Memory、单 Agent、任务、同步、备份与 NSIS 更新；文本/Markdown/JSON/XML/CSV/代码已可编辑、AI 提案、逐项审阅、验证并保存；Office/PDF/图片编辑尚未实现。

## 快速开始

### 1. M0-A 本地问答（真实索引与模型）

要求 Node 24+（使用内置 `node:sqlite`）。渲染层是 React 19 + TypeScript + Vite；首次运行需要安装开发依赖。

```bash
npm install             # React/Vite 构建链 + Electron
npm run doctor          # 检查 FTS5 与 Ollama
npm start               # 构建 React 渲染层并启动：http://127.0.0.1:4173
```

`npm start` 会先 `build:renderer`，然后由本地服务把 React 工作台挂在 `/`。旧渲染层保留在 `/legacy`，没有安装依赖时可用：

```bash
npm run start:legacy    # 零依赖启动旧工作台
```

桌面端（Electron 45 + 原生文件夹选择 + typed IPC）：

```bash
npm install             # 安装 Electron / React 构建依赖
npm run desktop
npm run dist            # 构建未签名便携版：release/StartNight-0.1.0-portable.exe
```

桌面端由主进程启动同一个本地 HTTP 服务，窗口通过 `contextIsolation + sandbox` 加载 React 工作台；preload 只暴露 `getInfo`、`chooseFolder`、最小化 / 最大化 / 关闭与菜单事件。`npm run desktop` 会先构建渲染层。

> 选 Electron 45 而不是最低要求的 33：Electron 33 内置 Node 20，没有 `node:sqlite`；45 内置 Node 24，可直接复用现有 SQLite/FTS5 运行时。设计与架构契约不变。

打开页面后：

1. 点标题栏项目名或左侧文件夹图标，填入项目文件夹绝对路径（默认当前目录），点「打开并后台索引」。
2. 文本、Markdown、代码、CSV、PDF（依赖本机 `pdftotext`）会在 Worker 中解析并写入 `<项目>/.startnight/startnight.db`；索引期间界面仍可浏览、提问。
3. 在右侧提问。默认使用本机 Ollama 的 `qwen3:30b-a3b`；没有 Ollama 时在模型 pill 里切到 **Mock（离线）**，仍可完整体验索引、引用、验证与 Trace。
4. 回答中的引用可点击回跳原文并高亮行号 / 页码；展开「证据包」查看逐字 quote；点「Trace」查看每一步的输入输出。
5. 在预览里选中文字会出现划词工具条：问 AI / 解释 / 翻译 / 总结。对话范围可在「项目」与「文件」之间切换。

也可以完全用命令行：

```bash
npm run doctor
npm run index -- .
npm run ask -- . "StartNight 的五个内核是什么？" --mock
npm run ask -- . "支付回调怎么验签？" --model qwen3:30b-a3b
npm run runs -- .
node --no-warnings src/cli.js trace <runId> .

# 记忆
npm run memory -- list .
npm run memory -- remember . "支付回调统一用 HMAC-SHA256，签名头是 X-Signature。" --type decision
npm run memory -- export .
npm run memory -- forget . <memoryId>

# 项目迁移（规则 + 记忆 + Run 轨迹 + 文档清单，不含源文件与绝对路径）
node --no-warnings src/cli.js export . --output startnight-export.json
node --no-warnings src/cli.js import ./another-project startnight-export.json
```

说明：

- 默认 Ollama 地址是 `http://127.0.0.1:11434`；会自动把 `OLLAMA_HOST=0.0.0.0` 这类绑定地址规范成 loopback 客户端地址。
- `--mock` 是确定性离线模型：它只引用检索到的原文，不调用网络，用于测试整条链路。
- PDF 解析调用本机 `pdftotext`（Poppler）。没有安装时，该文件会在索引结果里显示为失败，不会静默跳过。
- `.startnight/` 是本机索引与运行记录，已加入 `.gitignore`。删掉它即可全量重建。
- 索引在独立 Worker 中运行，HTTP 服务与界面不被阻塞；进度、当前文件与结果写入任务抽屉。取消与 1000 文件压测仍属 M0-A 收口项。

### 2. 交互原型

原型是纯静态页面，不需要安装依赖或构建：

```bash
# Windows
start prototype\index.html

# macOS
open prototype/index.html
```

也可以直接双击 `prototype/index.html`。

> 原型中的 AI 回答、索引进度、任务进度均为本地模拟数据，不会发起网络请求，也不会上传任何文件。

## M0-A 运行时能做什么

### 工作台外壳

- 按 `prototype/` 与 PRD §7.4 的当前实现：标题栏、图标栏、项目侧栏（文件树 / 索引卡 / 项目规则）、中部多标签预览/文本编辑器、右侧对话/修改审阅（上下文 chips / 引用 / 证据包）、底部状态栏。目标四区编辑工作台尚未实现。
- 任务抽屉展示后台索引进度与最近 Run；命令面板（`Ctrl K` / `Ctrl P`）可打开文件、执行命令，或搜索全项目正文并跳到引用位置。
- 打开项目对话框会记住最近 8 个项目，可一键切换或从列表移除。
- 「未找到」时会给出可操作建议：换关键词、改为项目范围重试、更新索引。
- 预览支持 Markdown 渲染、代码/文本行号、CSV 表格、PDF 文本页；代码预览带轻量语法高亮；引用回跳会高亮对应行或页。
- 划词工具条支持问 AI / 解释 / 翻译 / 总结；选中内容以引用卡片进入对话。
- 深色 / 浅色主题，模型与 Provider 切换，最近会话可回看 Trace。
- 页面刷新或重启后，最近会话从 Run 日志恢复；「新会话」用时间戳切分，不会删除历史。
- 命令面板里的「项目记忆…」可保存、启用、忽略、归档跨会话结论；回答会显示本次注入了哪些记忆。
- 命令面板「导出项目资料…」下载规则、记忆、Run 轨迹与文档清单；「导入项目资料…」恢复规则与记忆，索引按需重建。
- 回答操作里的「记住」会把该回答填入记忆对话框，确认或编辑后保存，不会静默写入。
- 在对话里输入「记住：支付回调统一用 HMAC-SHA256」会直接写入项目记忆（仍可在记忆面板编辑/归档），不会调用模型。
- 「项目规则」按钮打开 `.startnight/rules.md` 编辑器，保存后注入每次问答的 System Prompt。
- 流式回答进行中，发送按钮变为「停止」；已生成的片段保留，Run 标记为 cancelled。
- 索引任务写入 `jobs` 表；服务重启后遗留的 running 任务会标为 interrupted，UI 提示重新索引。

### 契约与执行边界

| 契约 | 现在做什么 | 测试 |
|---|---|---|
| **ToolGateway** | 工具白名单、工作区路径限制、风险分级、审批令牌、外网默认关闭、`tool_calls` 审计；原文读取统一走这里 | `tests/contracts.test.mjs` |
| **ContextManager** | 证据/规则/历史的预算裁剪，输出 system/user 与 `evidenceIds` | 同上 |
| **ModelRouter** | 本地 / Mock 路由、任务类型校验、云端 Provider 明确拒绝、L3 不出站 | 同上 |
| **KnowledgeService** | 项目集合的索引、统计、检索、文档列表与受控原文读取 | 同上 |
| **MessageBus** | Run / Step 生命周期事件（`run.started` → `step.completed` → `run.finished`）；校验类型/payload/taint，落 `bus_events` 并可回放 | 同上 |
| **PolicyEngine / EgressPolicy** | 工具白名单、写入默认关闭、外网默认关闭、主机白名单、L3 零出站 | `tests/security.test.mjs` |
| **DataProvenance** | 文件证据标记 `authority=file`、`trust=untrusted-content`；文件内容不能自封为系统指令 | 同上 |
| **注入检测** | 识别“忽略之前指令 / 上传密钥 / 执行命令”等文本，降权并在 Prompt 与 UI 标注 | 同上 |

- 文件读取经过 ToolGateway，结果标记为 `untrusted-content` 并写入审计。
- 文件写入默认拒绝；即使启用也必须先取得可过期的审批令牌，参数变化会使令牌失效。
- `net.fetch` 默认拒绝；EgressPolicy 对 L3 数据强制零出站，主机需显式白名单。
- 检索会扫描注入模式（忽略指令、上传密钥、执行命令等）：片段仍作为证据保留，但降权 30%，Prompt 加警告，UI 显示「疑似注入」。
- 设置面板的「工具边界」会显示当前策略与最近调用。

### 桌面壳与 IPC

- 前端：React 19 + TypeScript + Vite（`renderer/`），构建输出 `src/web/react/`，默认挂在 `/`；旧渲染层保留在 `/legacy`。
- Electron 主进程启动本地服务（随机 loopback 端口），窗口只加载该 origin。
- `webPreferences`：`contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`。
- preload 通过 `contextBridge` 暴露最小 API：`getInfo()`、`chooseFolder()`、`minimize()`、`toggleMaximize()`、`close()`；IPC handler 校验 sender origin。
- 桌面端「打开项目」可直接调用系统文件夹选择器；浏览器端保留路径输入。
- 原生菜单与快捷键：打开项目 `Ctrl+O`、命令面板 `Ctrl+K`、新会话 `Ctrl+N`、切换主题 `Ctrl+Shift+L`、任务队列 `Ctrl+Shift+T`。
- 单实例锁：再次启动会聚焦已有窗口，不会开第二个应用实例。
- 打包：`npm run dist` 生成便携版 `release/StartNight-0.1.0-portable.exe`（asar 关闭、默认图标）。
- 自签名（开发用）：`npm run sign:release` 使用本机 `CN=StartNight Dev` 证书签名最新便携版与 `win-unpacked/StartNight.exe`；`npm run sign:release:local` 同时在当前用户 Root / TrustedPublisher 信任该证书。
- 自签名证书只在本机验证为 `Valid`；其他机器需手动导入 `%USERPROFILE%\.startnight\certs\startnight-dev.cer`，它不是公共信任证书。真实 NSIS 0.1.0→0.1.1 更新、健康失败回滚、卸载、注册表/快捷方式/卸载器签名校验和主要故障注入已在 `B3_NSIS_E2E_REPORT.md` 记录；干净机器、机器重启、真实更新服务器、证书轮换与跨机器信任仍未验收；公共受信签名未完成。

### 记忆与单 Agent

- **Memory 内核**：显式写入（`user_explicit`）、归一化去重、同主题冲突链接（`contradicts`）、启用 / 忽略 / 归档、JSONL 导出；所有变更写 `memory_events`。
- **注入**：检索按相关性 × 类型权重 × 置信度 × 新鲜度排序，最多 6 条、约 1200 字；以 `[记忆 M1]` 标注，和 `[资料]` 明确区分，不伪装成文件引用。
- **安全**：疑似密钥、私钥、身份证号直接拒绝写入；敏感记忆不进入云端（M0-A 本身也没有云端 Provider）。
- **单 Agent**：`AgentRuntime` 以有界预算执行一次 Query Run，记录 `agent_runs`（步骤数、记忆数、状态），复用同一套 Knowledge / Context / Model / Verifier 契约。
- **角色配置**：`src/core/roles.js` 定义角色预算与附加规则；新增角色只改配置，不改编排代码。
- **任务图**：`JobService` 支持依赖、失败/取消级联、超时回收与幂等键；索引任务已走同一套 Job 生命周期。
- **单写者**：`project-store` 为每个项目复用一个 DatabaseWriter 连接；索引 Worker 只解析文件，把片段 IPC 回主进程写入，不再持有数据库连接。
- **迁移与恢复**：`schema_migrations` 按版本只应用一次；进程启动时把遗留的 running Run / Agent Run / Job 标记为中断，避免幽灵进度。
- **事务 Outbox**：`run.finished` 与 Run 状态同事务写入 `outbox_events`；投递按 id 顺序、标记已发布，失败重试，崩溃后由下一次 relay 补发。
- **同步就绪写入**：记忆写入与 `sync_ops` 同一事务提交，`seq` 单调；sync op 写入失败时实体写入回滚，不会出现“实体写了、op 丢了”。
- **所有权 ticket**：项目级 lease + fencing token；交接前源设备冻结，目标凭 ticket 接受，token 递增后旧设备与旧 token 写入被拒绝。
- **检查点续跑**：Step 保存检索证据与 Prompt 检查点；模型失败或进程中断后可从检查点恢复，不必重新索引/检索。`POST /api/resume` 与 Trace 弹窗的「从检查点恢复」已接通。
- **写入幂等**：写请求可携带 `requestId`；同一 id 重试返回首次结果，不重复写入；同一 id 复用于不同操作会被拒绝。
- 自动记忆提取已存在（`memory-extraction.js`，问答路径调用）；会话摘要仍未实现；Embedding/向量召回源码存在，生产验收未完成。（2026-12-14 审计校准）

### 索引

- 递归扫描项目文件夹，忽略 `.git`、`node_modules`、`dist`、`.startnight` 等目录与隐藏文件
- 支持 Markdown、纯文本、常见代码/配置文件、CSV/TSV、PDF
- 按内容哈希做增量索引：未变化文件跳过，变化文件整体替换旧片段，删除文件同步移除索引
- Markdown 按标题与长度分片；PDF 按页分片并保留页码
- 每个片段保存 `chunkId`、文件、行号/页码、正文与 token 数
- 索引在 Worker 中后台执行，可查看进度、可取消；已提交的文件会保留，下次继续
- 打开项目后启动文件监听：源文件改动经防抖自动触发增量索引；`.git`、`node_modules`、`.startnight` 与编辑器临时文件被忽略
- 1000 文件混合项目自动化（md / 代码 / CSV / 文本 / PDF）：首次索引、取消后恢复、单文件增量、带引用提问全流程约 2.5s（本机测试环境）

### 检索

- SQLite FTS5 BM25
- 中文按「完整片段 + 单字 + bigram」入索引，查询优先使用多字词，避免「的 / 在」造成假命中
- 问题短语与文档权威度重排：PRD/架构/README 等文档优先，测试、示例、原型降权
- 同文件重叠片段去重，单文件最多两条证据，避免引用堆叠
- 返回证据包：`chunkId`、文件、locator、逐字 quote、BM25 与重排分
- `GET /api/search` 提供不带模型的全项目正文搜索，命令面板直接展示命中片段

### 回答与验证

- Provider 抽象：本机 Ollama `/api/chat`，或离线 Mock
- 流式回答：`POST /api/ask/stream` 用 SSE 推送 token，UI 增量渲染；可中途停止；结束后仍走引用展开与逐字验证
- 追问会带上最近 6 轮对话历史（`ContextManager` 预算裁剪），不会无限膨胀
- Prompt 强制模型只引用 `[E1]` 证据编号，不允许编造文件名与行号
- 引用展开为 `[文件:行号/页码]`，并回写到 Citation 表
- Verifier 逐条检查：引用必须在证据包中，quote 必须能在原文片段中逐字定位
- 证据不足时不调用模型，直接返回「未找到」，避免用常识补答案
- 状态：`verified` / `partial` / `failed` / `not_found`
- 对话范围支持「项目」与「当前文件」；项目规则从 `.startnight/rules.md` 读取并注入 Prompt

### Trace

- 每次提问创建 Run，记录 retrieve → prompt → generate → verify 四步；Run 创建时写入 `verify_spec`
- 每一步保存输入、输出、起止时间；未通过核验不得标记 completed
- 引用单独落表，保存 chunkId、文件、locator、quote、是否通过核验
- 页面与 CLI 都可以回看 Trace

### 本地边界

- HTTP 服务只监听 `127.0.0.1`
- 原文读取统一经过 ToolGateway：工作区路径校验，拒绝 `../` 与绝对路径，并写入 `tool_calls` 审计
- 文件写入默认拒绝；启用后也必须先取得审批令牌，参数变化会使令牌失效
- `net.fetch` 默认拒绝；除本机 Ollama 外不发网络请求；Mock 模式完全离线
- 运行时不会修改项目文件，也不会执行项目里的代码
- 预览上限：文本 4MB；索引上限：文本 5MB、PDF 50MB

## 交互原型能做什么

### 读

- Markdown、TypeScript / JSON、PNG/SVG、CSV、Excel、PDF 六类预览
- 文件树、文件搜索、多标签页、面包屑、PDF 翻页、图片缩放、Excel sheet 切换
- 深色 / 浅色主题切换，偏好保存在 `localStorage`

### 问

- **划词提问**：在预览里选中文字，浮出工具条；「问 AI」只把选区填入输入框，方便补充问题
- **整文件问答**：文档头部「问全文」直接生成带引用的总结
- **项目问答**：切换对话范围为「项目」，回答基于跨文件资料（模拟）
- **引用回跳**：回答中的引用可点击，打开对应文件并高亮原文位置
- **上下文可见**：对话上方固定展示项目、文件、选区与对话范围
- **模型 / 范围切换**：模型 pill 与「自动 / 文件 / 项目 / 全局」范围菜单

### 做

- 底部**任务抽屉**：运行中、排队、已完成任务，支持暂停 / 继续 / 取消 / 重试
- 模拟 worker 进度：排队任务会自动开始，进度实时推进，完成后弹出 toast
- 从模板或一句话创建任务；从任意回答生成任务
- **待办与提醒**：新增、完成、删除；提醒支持开关与自然语言演示
- 从 AI 回答一键「插入待办」

### 记

- 项目切换（文档项目 / 代码仓库项目两套数据）
- 项目规则编辑（`.startnight/rules.md` 模拟）
- 模型路由与隐私设置、忽略规则、快捷键表

## 建议的体验路径

### M0-A 运行时

1. `npm start`，打开 `http://127.0.0.1:4173`。
2. 点标题栏项目名，填一个真实项目目录，点「打开并后台索引」。
3. 在模型 pill 里切到 Mock，问一个项目里的问题，观察 `已验证` 徽标、引用 chip、证据包和 Trace。
4. 再切回 Ollama，问同一个问题，对比真实模型归纳与引用质量。
5. 点引用 chip，确认原文回跳与行高亮；点「查看 Trace」，确认四步都能回放。
6. 问一个资料里没有的问题，确认回答是「未找到」，而不是编造。

### 交互原型

1. 打开 `prototype/index.html`，等待 1 秒，顶部出现「交互原型已就绪」。
2. 在 PRD 中**选中一段文字**（例如「3. 核心闭环」的三条），浮条出现。
3. 点「问 AI」→ 选区进入输入框上方 → 输入问题或直接发送。
4. 等回答出现后，点击回答底部的**引用 chip**，观察文件打开与原文高亮。
5. 点聊天头部右上角的**模型 pill**切换模型；点输入框左下角「自动」切换对话范围。
6. 按 `Ctrl K` 打开命令面板，输入「季度」或「预算」快速打开 PDF / Excel。
7. 点标题栏右上角任务图标（或 `Ctrl Shift T`）打开任务队列，试试暂停 / 继续。
8. 点 `Ctrl Shift L` 打开待办与提醒，新增一条待办。
9. 点右上角齿轮（或 `Ctrl ,`）查看模型路由、索引隐私、外观设置。
10. 按 `Ctrl Shift Space` 演示「任意应用划词」的系统级浮窗。

## 快捷键

| 操作 | 快捷键 |
| --- | --- |
| 命令面板 | `Ctrl K` / `Ctrl P` |
| 任务队列 | `Ctrl Shift T` |
| 待办与提醒 | `Ctrl Shift L` |
| 新会话 | `Ctrl N` |
| 设置 | `Ctrl ,` |
| 全局划词演示 | `Ctrl Shift Space` |
| 发送消息 | `Enter` |
| 换行 | `Shift Enter` |
| 关闭浮层 / 取消选区 | `Esc` |

## 测试与验收

```bash
npm test              # 全部自动化检查（当前基线 333 项；以实际输出为准）
npm run test:docs     # 只跑文档契约
npm run test:tool-registry # M5.1 Tool Registry / JSON Schema 最小子集
npm run test:tool-runtime  # M5.2 只读 Runtime：权限、超时、取消、并发、审计
npm run test:approval      # M5 C1 Review Acceptance / Execution Approval
npm run test:c2-schema     # M5 C2.1 Schema 35 / Receipt / 状态约束
npm run test:apply-intent  # M5 C2.2 Apply Intent / Approval 原子关联 / 子进程崩溃
npm run test:prototype
npm run test:core     # 分块、FTS、引用、验证、增量索引
npm run test:contracts # ToolGateway / ContextManager / ModelRouter / KnowledgeService / MessageBus / verify_spec
npm run test:security # PolicyEngine / EgressPolicy / 来源标注 / 注入检测
npm run test:arch     # 架构边界 lint（SQLite / Provider / 渲染层）
npm run test:state    # STATE-01 状态转换权威与 ToolGateway / Memory 拒绝非法转换
npm run test:jobs     # ARCH-05 任务图依赖、级联取消、超时、幂等与 VER-01 完成门禁
npm run test:dbw      # DBW-01 项目级单写者连接复用与空闲回收
npm run test:scheduler # DBW-02 交互优先写入、后台让出事件循环与等待延迟指标
npm run test:lanes    # CONC-01/02 交互不排队、index 1 槽、batch 2 槽与交互繁忙时暂停索引
npm run test:sync-transfer # SYNC-02/03 全量同步、按项目隔离、依赖闭包与 digest 一致
npm run test:m0c     # SEC-03/04、TOOL-05/06、PROV-01～04、ROUTE-02、OWN-03、EXEC-02/03、ARCH-10
npm run test:view    # VIEW-01/02 ExecutionView 缺口、待收敛与重放
npm run test:fault   # 故障注入：写失败审计、verifying 中断恢复
npm run test:m1      # M1 混合检索、集合、claim 三态、澄清、去重/版本/冲突、manifest、egress、loop
npm run test:interaction # ARCH-07 澄清卡持久化与会话恢复
npm run test:m2-agents # AGT-01～08 多 Agent 拓扑、预算、仲裁、污点、死锁
npm run test:m2-concurrency # CONC-04/05/08 Provider 限流、队列上限与单写者并发
npm run test:m2-memory # MEM-02/07 自动提取门槛与 scope/敏感隔离
npm run test:m2-sync   # SYNC-06/09 无索引同步包与断网续传
npm run test:m2-accuracy # CORE-04 引用准确率 ≥ 90%
npm run test:m3-security # SEC-05/06/08/10、VER-02/03、CLAIM-03/04、CTX-04
npm run test:m4-docking # DOCK-01～12 对接生命周期、能力卡、出站与撤销
npm run test:m4-providers # Anthropic/OpenAI 兼容原生 fetch、SSE、错误映射与路由
npm run test:m4-provider-config # 多 Provider profile、默认选择、密钥脱敏与环境变量 profile
npm run test:m4-export # Markdown 可读导出、规则/记忆/会话/文档与绝对路径检查
npm run test:m4-lan    # 局域网令牌、只开放 /api/sync/* 与本地信息接口
npm run test:m4-xlsx   # XLSX 预览解析与 /api/file table 返回
npm run test:semantic # Ollama/OpenAI embedding、懒嵌入与向量-only 召回
npm run test:m5-evolution # EVO-01～06 提案/审批/shadow/回滚/安全不可进化
npm run test:todos     # CORE-06 待办、提醒聚合与确认
npm run test:personal-collection # 个人集合显示/默认隔离与文件预览
npm run test:health    # /api/health、优雅关闭与迁移版本
npm run test:migrations # 迁移只应用一次；重启恢复中断的 Run / Agent / Job
npm run test:outbox   # 事务 Outbox、顺序投递、幂等与崩溃补发
npm run test:sync     # SYNC-01 记忆写入与 sync_ops 同事务、seq 单调、失败回滚
npm run test:ownership # 所有权 lease、冻结、ticket 交接、过期与 fencing
npm run test:resume   # Run/Step 检查点，模型失败后从 Prompt 检查点续跑
npm run test:idempotency # DBW-03 requestId 写入幂等
npm run test:transfer # 项目导出/导入、敏感记忆排除、去重与规则恢复
npm run test:desktop  # Electron IPC 辅助函数与隔离配置静态检查
npm run test:scale    # 1000 文件后台索引、取消、覆盖率与单文件增量
npm run test:watch    # 文件监听触发增量索引、忽略目录与临时文件
npm run test:api      # 索引 / 提问 / Trace / 文件回跳 / 路径限制 / 工具边界
npm run test:web      # 真实浏览器走完 React 工作台全链路
npm run test:react    # React 路由 /react 的独立核心链路
npm run build:renderer # 构建 React 渲染层
```

- 文档契约检查：必需文档、关键章节、数据表字段、需求覆盖、过期结论。
- 原型冒烟检查：文件树、Markdown / 代码 / 表格 / PDF / 图片预览、划词工具条、引用回跳、任务抽屉、主题切换、控制台错误。
- M0-A 核心测试：中文分块与 FTS 命中、带引用回答、未找到、增量替换与删除、伪造引用拒绝、多引用展开。
- 契约测试：工作区路径越界、写入审批与令牌失效、网络拒绝、证据预算裁剪、云端路由拒绝、知识库检索与审计、MessageBus 事件顺序、会话恢复、记忆去重/冲突/敏感拒绝、单 Agent 预算与记忆注入、流式增量与中途停止。
- 安全测试：注入模式识别、EgressPolicy 默认关闭/L3 零出站/主机白名单、PolicyEngine 写入与网络策略、疑似注入片段降权与 Prompt/UI 标注。
- 架构测试：只有 `db.js` 可直接使用 `node:sqlite`；Provider 只能经 ModelRouter / 组合根接入；渲染层只能走 HTTP。
- 契约测试：MessageBus 事件校验、taint/traceId、持久化与重启后回放；Run 带 `verify_spec`，未验证不得 completed，状态不可重复转换。
- 状态测试：Run / Agent Run / Job / ToolCall / Memory 转换表；跨模块直接 `UPDATE` 权威状态被架构 lint 拒绝。
- 迁移/恢复测试：schema 版本只应用一次；重启后 running 的 Run / Agent Run / Job 分别标为 interrupted / failed / interrupted。
- Outbox 测试：事件入队、顺序投递、重复 relay 不重复消费、订阅失败保留 pending 并重试、崩溃后补发、`run.finished` 与 Run 状态同事务。
- 续跑测试：模型失败后 Run 标记 error；从 retrieve/prompt 检查点恢复并重新生成/验证；无检查点拒绝恢复；重复恢复已完成的 Run 被拒绝。
- 幂等测试：同一 requestId 只执行一次写函数；重试返回首次结果；不同操作复用 requestId 被拒绝；无 requestId 保持非幂等。
- 写入权威：`INSERT INTO memories / runs / agent_runs / jobs / tool_calls / bus_events` 只能出现在各自权威模块。
- 选区版本：文件 hash/mtime 随选区提交；源文件变化后旧的划词引用返回 409，不会静默使用。
- 运行观测：`GET /api/observability?runId=` 聚合 Run/Step/Citation、Agent 状态与预算、总线事件、工具调用与使用的记忆；Trace 弹窗直接展示。
- 迁移测试：导出包字段、敏感记忆默认排除、绝对路径不外泄；导入恢复规则与记忆、重复导入去重。
- 桌面测试：文件夹选择归一化、sender origin 校验、`contextIsolation/sandbox/nodeIntegration` 与 preload 白名单静态检查。
- 规模测试：1000 文件混合项目（含 PDF）后台索引、取消后恢复、覆盖率与错误数、单文件增量 <5s、PDF 页码引用、浏览器端文件树 30 秒内可用与索引期间 UI 可交互。
- 监听测试：文件改动自动触发增量索引；隐藏目录、`node_modules` 与编辑器临时文件不会触发。
- HTTP / Web 测试：真实启动本地服务，用 Mock Provider 走通索引 → 提问 → 验证 → Trace → 原文回跳；浏览器测试需要本机 Edge 或 Chrome，找不到时可用 `EDGE_PATH` 指定。
- 完整的验收矩阵、测试数据和里程碑门禁见 `docs/ACCEPTANCE_TESTS.md`。

> **边界**：M0-A 门禁已全绿——垂直切片（打开资料 → 提问 → 带引用回答 → 验证 → Trace）与 React 19 + TypeScript + Vite 渲染层、Electron 桌面壳 + typed IPC、ToolGateway 最小权限、PolicyEngine / EgressPolicy、来源标注、注入检测、四个显式契约、Memory 内核、单 Agent、角色配置、任务图、单写者 DatabaseWriter、流式回答与停止、项目规则编辑、文件监听、后台索引取消与任务持久化、1000 文件（含 PDF）规模测试、会话恢复均已落地。便携版与 NSIS 安装包已可构建；自动更新核心已实现但未完成真实端到端验收；公共受信签名未做；完整 Interaction 状态机（澄清、断线续传）属于 M1，尚未完成；Memory 只有显式写入，自动提取与向量召回未做；Office/OCR 预览未覆盖。并发、多 Agent、自进化、完整 PolicyEngine（所有权与审批策略）、交接、对接等后端能力**尚未实现**；多人协作与通讯中枢只做了 v1.4 预留设计，不进入 v0.1。

## 目录

```text
startnight/
├─ src/
│  ├─ core/
│  │  ├─ db.js          # node:sqlite 打开项目、建表、项目记录
│  │  ├─ text.js        # 归一化、分片、中文 token/bigram、短语抽取
│  │  ├─ indexer.js     # 扫描、增量哈希、解析、分片、FTS 写入
│  │  ├─ index-worker.js # 后台索引 Worker（进度回传，不阻塞 HTTP）
│  │  ├─ retrieval.js   # BM25 + 短语/权威度重排 + 重叠去重
│  │  ├─ context-manager.js # 证据 / 规则 / 历史预算与 Prompt 组装
│  │  ├─ prompt.js      # ContextManager 的兼容入口
│  │  ├─ citations.js   # [E1] / [文件:行] 引用展开
│  │  ├─ verifier.js    # 引用存在性与 quote 逐字核验
│  │  ├─ trace.js       # Run / Step / Citation 持久化与回放
│  │  ├─ provider.js    # Ollama + Mock
│  │  ├─ model-router.js # 本地 / Mock 路由、隐私与任务校验
│  │  ├─ knowledge-service.js # 项目集合：索引 / 检索 / 文档 / 原文
│  │  ├─ tool-gateway.js # 白名单、路径限制、写审批、外网关闭、审计
│  │  ├─ policy-engine.js # PolicyEngine / EgressPolicy
│  │  ├─ provenance.js  # 来源、信任、分级、authority
│  │  ├─ injection.js   # 指令性文本检测与降权依据
│  │  ├─ project-watcher.js # 文件改动监听与防抖
│  │  ├─ message-bus.js # Run / Step 生命周期事件
│  │  ├─ session-service.js # Interaction：按 Run 日志恢复最近会话
│  │  ├─ memory-service.js # Memory：显式记忆、去重、冲突、检索、导出
│  │  ├─ agent-runtime.js # 单 Agent：预算、agent_runs、契约编排
│  │  ├─ roles.js       # 角色注册与预算配置
│  │  ├─ job-service.js # 任务图：依赖、级联取消、超时、幂等
│  │  ├─ project-store.js # 项目级单写者连接复用
│  │  ├─ state-machine.js # 实体状态转换权威
│  │  └─ runtime.js     # 提问垂直切片编排
│  ├─ cli.js            # index / ask / runs / trace / doctor
│  ├─ server.js         # 本地 HTTP API + 静态外壳
│  └─ web/              # 零依赖 HTML/CSS/JS 界面
├─ docs/
│  ├─ PRD.md                    # 产品定位、范围、路线图、验收标准
│  ├─ COMPETITIVE_ANALYSIS.md   # 竞品矩阵、空位判断、功能补齐清单
│  ├─ COMPETITIVE_ANALYSIS_V3_20261113.md # 2026-11 重点六强：OpenClaw / Hermes / Harness / Claude / Codex / WorkBuddy
│  ├─ KNOWLEDGE_BASE_ARCHITECTURE.md # 私有资料知识库：集合/源/文档/片段、证据包、权限、导出与重建
│  ├─ DESIGN_VS_MARKET.md       # 本版设计与市面工具的逐项对比、强弱项与取舍
│  ├─ KERNEL_ARCHITECTURE.md    # 架子先行：五内核 + 调度/同步、垂直切片、M0 清单（v1.0）
│  ├─ KERNEL_ARCHITECTURE_V1.1.md # 两份评审合并：ToolGateway / ContextManager / ModelRouter、Query/Job、M0-A/B/C
│  ├─ KERNEL_ARCHITECTURE_V1.2.md # 状态权威、异步工具、Outbox、认知循环、换机 = Agent Handoff
│  ├─ KERNEL_ARCHITECTURE_V1.3.md # 所有权权威、执行对账、M0-A 安全边界、交接 vs 对接
│  ├─ KERNEL_ARCHITECTURE_V1.4.md # 预留且已冻结：多人分工与合并、通讯中枢（不排期）
│  ├─ TECH_DESIGN.md            # 架构、记忆、并发、多 Agent、安全、Provider 抽象
│  └─ ACCEPTANCE_TESTS.md       # 需求 ID、验收标准、测试数据与里程碑门禁
├─ tests/
│  ├─ docs.test.mjs             # 文档契约
│  ├─ prototype.test.mjs        # 原型冒烟
│  ├─ core.test.mjs             # 分块 / 检索 / 引用 / 验证 / 增量索引
│  ├─ api.test.mjs              # 本地 HTTP API
│  ├─ web.test.mjs              # 浏览器 UI 全链路
│  └─ helpers/browser.mjs       # Edge/Chrome CDP 启动与等待
├─ renderer/                    # React 19 + TypeScript + Vite 渲染层
├─ desktop/                     # Electron 主进程、preload、typed IPC 与测试辅助
├─ prototype/                   # 可点击交互原型（纯 HTML/JS）
└─ package.json                 # 运行时零业务依赖；Electron 仅桌面端 devDependency
```

## 下一步

实现基线是 `docs/KERNEL_ARCHITECTURE_V1.3.md`；`docs/KERNEL_ARCHITECTURE_V1.4.md` 只预留多人协作与通讯中枢、已冻结，不改变 M0–M5：

1. **M0-A 收口**：桌面安装包 / 自动更新 / 签名；ARCH/DBW 门禁条目补齐；KB-01～04 保持绿。
2. **M0-B 可靠性**：全系统唯一 `DatabaseWriter`、Job 状态机、完整 Run/Step 检查点、显式记忆、quick 验证、状态回放、取消 / 强杀 / 重启恢复、Transactional Outbox、`sync_ops` 出站表、所有权 ticket 骨架。
3. **M0-C 安全封口**：PolicyEngine、执行入口授权、`DataProvenance`、`EgressPolicy`、消息幂等、架构 lint、故障注入。
4. **M1 记忆与交互**：向量/混合检索、claim-level 证据、记忆关系 / 反馈 / 删除语义、澄清、会话状态机与流式引用。
5. **M2 多 Agent、并发与同步 v1**：Supervisor + Researcher / Operator / Reviewer、黑板、预算、仲裁、lane 调度、租约 / 背压、任务队列、工作区对接（配对）、同步文件夹。
6. **M3 交接、验证与换机**：`Handoff Protocol`、执行对账、类型化验收、安全五层深化、待办提醒。
7. **M4 功能与生态**：外部工具 / Agent 对接（MCP、HTTP、A2A）、多 Provider 完整路由、全局热键、导出、更多预览格式、可选中继 / 局域网直连。
8. **M5 受控自进化**：记忆合并、规则建议、技能草稿、路由提案、评测、审批、灰度与回滚。
9. **M6（预留，不排期）**：多人分工与合并、多通道通讯中枢。v0.1 只保留契约与 UI 占位，不实现。
