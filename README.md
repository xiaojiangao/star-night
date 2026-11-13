# StartNight

本地优先、证据优先的 AI 工作台。以「文件 / 项目」为上下文，以「证据链」为信任层，以「任务队列」为执行层，把读资料、问问题、派任务放进同一个窗口。先读懂，再回答，最后才动手；结果可以全量或选择性地带到另一台电脑。

当前仓库包含一版**产品设计文档 + 可交互原型**，不包含真实模型调用与 Electron 打包。

## 快速开始

原型是纯静态页面，不需要安装依赖或构建：

```bash
# Windows
start prototype\index.html

# macOS
open prototype/index.html
```

也可以直接双击 `prototype/index.html`。

> 原型中的 AI 回答、索引进度、任务进度均为本地模拟数据，不会发起网络请求，也不会上传任何文件。

## 原型能做什么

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
npm test              # 文档契约 + 原型冒烟
npm run test:docs     # 只跑文档契约
npm run test:prototype
```

- 文档契约检查：必需文档、关键章节、数据表字段、需求覆盖、过期结论。
- 原型冒烟检查：文件树、Markdown / 代码 / 表格 / PDF / 图片预览、划词工具条、引用回跳、任务抽屉、主题切换、控制台错误。
- 原型测试需要本机 Edge 或 Chrome；找不到时可用 `EDGE_PATH` 指定。
- 完整的验收矩阵、测试数据和里程碑门禁见 `docs/ACCEPTANCE_TESTS.md`。

> **边界**：当前通过的是“文档契约 + 原型交互”，不代表记忆、并发、多 Agent、自进化、安全这些后端能力已经达标。它们已写成 🟡 验收用例，等实现落地后再接入 L2/L3/L4 测试。多人协作与通讯中枢只做了 v1.4 预留设计，状态为 ⚪，不进入 v0.1。v1.4 已合并 gpt1.4 / gemini1.4 评审并**冻结**，不另开 v1.5；代码库不为 M6 建空表或空接口。

## 目录

```text
startnight/
├─ docs/
│  ├─ PRD.md                    # 产品定位、范围、路线图、验收标准
│  ├─ COMPETITIVE_ANALYSIS.md   # 竞品矩阵、空位判断、功能补齐清单
│  ├─ DESIGN_VS_MARKET.md       # 本版设计与市面工具的逐项对比、强弱项与取舍
│  ├─ KERNEL_ARCHITECTURE.md    # 架子先行：五内核 + 调度/同步、垂直切片、M0 清单（v1.0）
│  ├─ KERNEL_ARCHITECTURE_V1.1.md # 两份评审合并：ToolGateway / ContextManager / ModelRouter、Query/Job、M0-A/B/C
│  ├─ KERNEL_ARCHITECTURE_V1.2.md # 状态权威、异步工具、Outbox、认知循环、换机 = Agent Handoff
│  ├─ KERNEL_ARCHITECTURE_V1.3.md # 所有权权威、执行对账、M0-A 安全边界、交接 vs 对接
│  ├─ KERNEL_ARCHITECTURE_V1.4.md # 预留且已冻结：多人分工与合并、通讯中枢（不排期）
│  ├─ TECH_DESIGN.md            # 架构、记忆、并发、多 Agent、安全、Provider 抽象
│  └─ ACCEPTANCE_TESTS.md       # 需求 ID、验收标准、测试数据与里程碑门禁
├─ tests/
│  ├─ docs.test.mjs             # 文档契约：章节、数据表、需求覆盖
│  └─ prototype.test.mjs        # 原型冒烟：预览、划词、引用、队列、控制台错误
├─ prototype/
│  ├─ index.html        # 应用外壳 + SVG 图标 sprite
│  ├─ styles.css        # 设计系统（深色 / 浅色）与全部组件样式
│  ├─ data.js           # 两个项目、18 个文件、对话、任务、待办等模拟数据
│  └─ app.js            # 交互层：预览、划词、对话、引用、队列、命令面板
└─ package.json         # 仅用于跑测试，无运行时依赖
```

## 原型边界

- 没有真实模型、向量库、文件读取或 Electron 进程；数据全部内联在 `data.js`
- 预览使用预渲染 HTML / SVG / 表格数据，不是真正的文件解析器
- 设置、任务进度、提醒在刷新后重置（主题会保留）
- 全局划词是模拟浮窗，不涉及系统级快捷键与辅助功能权限

## 下一步

按 `docs/PRD.md` 的里程碑推进。第一优先级是**架子**，不是功能数量。实现基线是 `docs/KERNEL_ARCHITECTURE_V1.3.md`；`docs/KERNEL_ARCHITECTURE_V1.4.md` 只预留多人协作与通讯中枢、已合并评审并冻结，不改变 M0–M5，也不另开 v1.5：

1. **M0-A 最小运行时（约 2 周）**：五个内核 + `ToolGateway` / `ContextManager` / `ModelRouter` 契约、最小 SQLite 持久化、单 Agent、Query Run、真实文件问答与引用；ToolGateway 从一开始就有白名单、工作区路径限制、写入审批、外网默认关闭。
2. **M0-B 可靠性（约 2 周）**：全系统唯一 `DatabaseWriter`、Job 状态机、完整 Run/Step 检查点、显式记忆、quick 验证、状态回放、取消 / 强杀 / 重启恢复、Transactional Outbox、`sync_ops` 出站表、所有权 ticket 骨架。
3. **M0-C 安全封口（约 1–2 周）**：PolicyEngine、执行入口授权、`DataProvenance`、`EgressPolicy`、消息幂等、架构 lint、故障注入。
4. **M1 记忆与交互**：解析与混合检索、claim-level 证据、记忆关系 / 反馈 / 删除语义、澄清、会话状态机与流式引用。
5. **M2 多 Agent、并发与同步 v1**：Supervisor + Researcher / Operator / Reviewer、黑板、预算、仲裁、lane 调度、租约 / 背压、任务队列、工作区对接（配对）、同步文件夹、全量与按项目同步。
6. **M3 交接、验证与换机**：`Handoff Protocol`（所有权权威 / fencing / 审批重确认 / 冲突 / 换机恢复）、执行对账、类型化验收、安全五层深化、待办提醒。
7. **M4 功能与生态**：外部工具 / Agent 对接（MCP、HTTP、A2A）、多 Provider 完整路由、全局热键、导出、更多预览格式、可选中继 / 局域网直连。
8. **M5 受控自进化**：记忆合并、规则建议、技能草稿、路由提案、评测、审批、灰度与回滚。
9. **M6（预留，不排期）**：多人分工与合并（`WorkItem` / `Contribution` / `MergeProposal`）、多通道通讯中枢（飞书 / 微信官方 / Slack / 邮件 / 内置通讯）。v0.1 只保留契约、预留表与 UI 占位，不实现；边界见 `docs/KERNEL_ARCHITECTURE_V1.4.md`。
