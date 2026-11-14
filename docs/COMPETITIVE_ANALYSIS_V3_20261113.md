# StartNight 竞品分析 v3（2026-11-13）

> 范围：AI 工作台 / Agent 运行时 / 桌面执行 / 通讯入口四类产品。
> 方法：公开资料 + 官方文档 + 第三方实测，检索时间 2026-11。所有数字标注口径；厂商自述数据不等于独立验证。
> 与旧文的关系：`docs/COMPETITIVE_ANALYSIS.md` 覆盖「AI 工作台」层；根目录 `COMPETITIVE_ANALYSIS_V2_20261113.md` 是补丁式判断。本文重做横向矩阵，并复核 v2 的三个结论。
> 边界：StartNight 仍是**设计与原型**，本文的「StartNight」一列指设计目标，不是已交付能力。

---

## 0. 结论摘要

1. **竞争已经从「模型谁强」转到「harness 谁强」。** 2026 年的热门产品——OpenClaw、Hermes Agent、DeepSeek Harness、Claude Cowork、Codex、WorkBuddy——卖的都是运行时、工具、沙箱、记忆、入口和交付，而不是模型本身。模型是它们共同的上游。
2. **「本地 + 多模型 + 记忆 + 技能 + 任务队列」已经不是差异点。** 这五样在 OpenClaw / Hermes / DeepSeek Harness 里基本免费，在 WorkBuddy / ima 里已经产品化。StartNight 不能拿它们当卖点。
3. **还没被占住的只剩一层：项目级、跨格式、claim 级证据 + 可审计执行。** 市面上的引用大多停在「来源级」；WorkBuddy 的实测显示「引用为真但不支持结论」仍是常态；NotebookLM 强在资料内 grounding，不做跨项目核对；Hermes / OpenClaw 的记忆不是证据。
4. **但窗口在收窄。** Claude Cowork 已经把「桌面知识工作 Agent」做成了产品；WorkBuddy 的引用与文件问答在快速补强；Hermes 的记忆和技能在逼近「项目上下文」。StartNight 必须在 6–12 个月内把证据链做成可验证的产品能力，而不是文档里的形容词。
5. **战略上应「不做通用 Agent，做证据工作台」；战术上应「集成 harness，不自建 harness」。** 通讯入口、插件市场、多通道、通用办公交付都不要做；把 OpenClaw / Hermes / Claude Code / Codex 当上游或执行器，用 MCP / A2A 对接。

---

## 1. 2026 的竞争格局：三层，不是一层

| 层 | 卖什么 | 代表 | 竞争状态 |
|---|---|---|---|
| **基础设施层** | 运行时、工具协议、沙箱、模型路由、入口网关 | OpenClaw、Hermes Agent、DeepSeek Harness、Claude Code、Codex | 开源 + 大厂同时压价，快速商品化 |
| **工作台层** | 面向具体工作流的桌面/云产品 | Claude Cowork、WorkBuddy、ima.copilot、Manus、StartNight | 正面战场，拼分发与场景 |
| **证据层** | 引用、溯源、核对、审计、可迁移 | NotebookLM、StartNight（设计） | 仍是空位，但正在被上层产品「顺手补」 |

关键变化：**基础设施层正在向上吞工作台层**。Hermes 内置 Kanban、cron、子 Agent、消息网关；OpenClaw 内置 WebChat、技能市场、设备节点；DeepSeek Harness 连 Agent Loop 都插件化。任何「我也能做运行时」的叙事，都会被这三家免费方案压扁。

StartNight 的五个内核（记忆、Agent 运行时、消息总线、交互、验证）在架构上是对的，但**内核不是护城河**——它是入场券。护城河只能在证据层和工作流层。

---

## 2. 竞品矩阵

### 2.1 核心六强

| 产品 | 阵营 | 部署 | 上下文单位 | 证据能力 | 执行/审批 | 记忆 | 定价（公开口径） | 对 StartNight 威胁 |
|---|---|---|---|---|---|---|---|---|
| **OpenClaw** | 开源个人 Agent 网关 | 自托管（本机/VPS） | 会话 + 通道 + 设备 | 弱：无 claim 级核对 | 强：浏览器/设备/技能；默认权限大 | Markdown 记忆 + 会话 | MIT，软件免费；成本是 token + 主机 | **中低**：不是工作台，但是入口与执行底座；应集成 |
| **Hermes Agent** | 开源自治 Agent | 本机/服务器/云 | 个人助理 + 长期记忆 | 弱：记忆不等于证据 | 强：40+ 工具、子 Agent、cron、多后端 | **强**：分层记忆 + 自建技能 | MIT；Cloud 订阅约 $20–200/月；企业版另计 | **高**：理念最接近（本地、记忆、技能、任务） |
| **DeepSeek Harness** | 开源 Agent 运行时 | 本机/容器 | 会话 + 工作区 + 插件 | 中：append-only 日志可回放，但不是 claim 证据 | 强：OS 级沙箱、四种模式、子 Agent | 会话日志 + 插件（记忆靠插件） | MIT，免费；成本是 token | **中**：运行时商品化；是底座不是工作台 |
| **Claude Cowork** | 大厂桌面知识工作 Agent | 桌面沙箱 + 云会话 | 文件夹 / 任务 | 中：有 trace 与操作记录，非 claim 级 | 强：Auto 模式、删除需许可、MCP 连接器 | 中：会话 + 项目指令 | 含在 Pro $20 / Max $100–200；无免费档 | **高**：直接抢「桌面读问做」 |
| **Claude Code** | 大厂终端/IDE Agent | 本地终端 + IDE + 云 | 代码仓库 | 中：trace/checkpoint，非证据语义 | 强：权限模式、子 Agent、hooks | 中：CLAUDE.md + 会话 | Pro/Max/API；headless 另有额度池 | **中**：开发者「做」的强对手；可作执行器 |
| **Codex** | 大厂代码 Agent | CLI/云/IDE | 代码仓库 | 中：diff + 审查，非证据语义 | 强：worktree、子 Agent、沙箱、PR 审查 | 中：AGENTS.md + 会话 | 含在 ChatGPT Plus $20 / Pro $100–200 | **中**：代码交付强；与文档证据场景重叠小 |

### 2.2 参照系

| 产品 | 定位 | 对 StartNight 的意义 |
|---|---|---|
| **WorkBuddy（腾讯）** | 办公 Agent 工作台，本地文件 + 云端任务 + 微信生态 | **中国市场最强分发对手**；证据是它的弱点，也是我们的切口 |
| **ima.copilot（腾讯）** | AI 知识库 / 个人知识管理 + Agent 模式 | 抢「个人知识与文件上下文」；与 WorkBuddy 同源，生态互补 |
| **Manus** | 通用云端 Agent，「一句话交付」 | 占住「把事做完」的心智；云端 + 积分计费是它的软肋 |
| **NotebookLM** | 资料研究 + 来源 grounding | 引用门槛的基准；不做项目执行与跨项目核对 |
| **Cursor** | 代码编辑器 + Agent | 代码场景没有缝隙；不构成文档工作台竞争 |
| **Cherry Studio / AnythingLLM** | 本地多模型客户端 / 知识库 | 证明「本地 + BYO Key」可行，但只是底座 |
| **Harness.io** | 企业 SDLC / Agent 交付平台 | B 端交付链路的对手；与个人工作台不同赛道 |

---

## 3. 重点产品判断

### 3.1 OpenClaw：入口与执行底座，不是工作台

**是什么**：MIT 开源的个人 AI 助手网关（前身 ClawdBot / MoltBot），Node.js/TypeScript，默认在本机跑一个 WebSocket Gateway（常见端口 `18789`），连接 20+ 消息通道（WhatsApp、Telegram、Slack、Discord、iMessage、Signal、Teams、Matrix、飞书等）、设备节点（摄像头、录屏、通知）、浏览器自动化和 ClawHub 技能市场。模型可接 Claude、OpenAI、Gemini、Bedrock、OpenRouter、Ollama 等。软件免费，没有官方托管；成本是 token 和主机。

**强在哪**：
- **入口最全**：把「在哪个 IM 里找到 Agent」这件事做到了极致。
- **环境触达深**：设备节点、浏览器控制、定时唤醒、Webhook、A2A 会话。
- **生态大**：技能多、集成多、社区活跃；可 24/7 跑在 VPS。
- **自托管**：Gateway、记忆、凭据留在本机，适合数据主权敏感用户。

**弱在哪**：
- **不是文档工作台**：没有项目级混合格式阅读、claim 级引用、跨文件矛盾检测。
- **安全债很重**：公开研究称约 13.5 万–27 万个实例暴露在公网，约 1.5 万个可被 RCE；ClawHub 上 26%–36% 的技能存在缺陷，出现过 341 个恶意技能的 ClawHavoc 事件；Gartner 称其为「不可接受的网络安全风险」。2.0 增加了权限模式、工作区隔离和可撤销授权，但「默认权限大」的基因没变。
- **成本不透明**：默认 heartbeat 每约 30 分钟唤醒一次，若携带长上下文，按 Opus 价格可能到每月数百美元；需要手动调隔离会话、轻上下文、便宜模型或拉长间隔。
- **运维门槛**：自托管、升级、插件兼容、凭据管理都要用户自己扛。

**对 StartNight 意味着什么**：
- **不要做通讯入口**。OpenClaw 已经免费且更强，做就是重复造轮子。
- **可以把它当可选通道适配器**：如果以后需要「从微信/Telegram 给 StartNight 派任务」，接 OpenClaw 的 Gateway，比自建 20 个通道现实得多。
- **它的安全危机是 StartNight 的反面教材**：默认只读、工作区路径限制、写入审批、外网默认关闭，这些在 v1.3 里已经写对；产品叙事上要把「最小权限 + 可审计」讲成信任卖点，而不是架构细节。

**威胁等级**：中低（产品重叠小），但**战略相关度高**（入口、执行、生态、安全范式）。

---

### 3.2 Hermes Agent：最像 StartNight 的对手

**是什么**：Nous Research 于 2026 年 2 月开源的 MIT Agent（Python），跑在本机/服务器/云，定位「会自我改进的数字员工」。核心是**分层记忆**（`MEMORY.md` / `USER.md` + SQLite/FTS5 可检索历史 + 用户建模）、**从任务中自动沉淀技能**（有审批门和 Curator 清理）、40+ 工具、MCP、cron、子 Agent、Kanban 任务板、多种执行后端（本地、Docker、SSH、Daytona、Modal 等），消息网关包括 Telegram、Discord、Slack、WhatsApp、微信。可接 Nous Portal、OpenRouter、GLM、Kimi、MiniMax、OpenAI、本地模型。Nous 在 2026 年 10 月完成 9000 万美元 B 轮，估值 15 亿美元；自述 2400 万+ 克隆、约 250 万日活级别的生态热度（口径需谨慎）。有 Hermes Cloud 托管和企业版（SSO、权限、审计、成本管理）。

**强在哪**：
- **理念最接近**：本地优先、持久记忆、多模型、任务与技能、消息入口，几乎覆盖 StartNight 的「记 / 做」两层。
- **自我改进闭环**：技能自动生成 + 审批 + 清理，是「受控自进化」的现成实现。
- **部署灵活**：从笔记本到 serverless，比 OpenClaw 轻（约 4GB RAM / 2 vCPU 可跑）。
- **迁移策略狠**：一条命令从 OpenClaw 迁移，直接吃对手生态。
- **有资本和社区势头**：B 轮、模型研究背景、开源口碑。

**弱在哪**：
- **个人助理，不是项目工作台**：上下文单位是「人/会话/长期记忆」，不是「一个项目里的需求文档 + 代码 + PDF + 表格」。
- **证据语义弱**：记忆是「它记得你说过什么」，不是「这条结论由哪个片段支持/反驳」；没有 claim 级核对、跨文件矛盾、未找到声明。
- **技能自进化的风险**：自动沉淀技能意味着行为会漂移；审批门和 Curator 是缓解，不是证明。对需要审计的场景不够。
- **UX 偏工程**：终端/服务器/脚本优先，非技术用户门槛高；文档预览、划词、引用回跳不是它的强项。
- **安全事件**：2026 年 6 月出现过未认证公开面板导致 SSH 后门的事件；运行时越强，暴露面越大。

**对 StartNight 意味着什么**：
- **这是最需要在定位上避开的对手**。如果 StartNight 说「本地 + 记忆 + 技能 + 任务」，用户会问「为什么不用 Hermes」。
- **必须把差异说成「证据」而不是「能力」**：Hermes 记得多，StartNight 要证明得清。前者优化「越用越懂你」，后者优化「每条结论可核查、可回滚、可带走」。
- **可以借鉴它的记忆分层和技能审批**，但不要做「自动生成技能」的默认行为；StartNight 的受控进化应该是「提案 + 评测 + 人工批准」，不是后台自改。
- **不要把「消息网关」当卖点**：Hermes 和 OpenClaw 都已经覆盖，且这是它们的核心战场。

**威胁等级**：**高**。这是产品哲学层面最接近的竞品，也是「本地优先」人设最容易被抢的对手。

---

### 3.3 Harness：基础设施正在商品化

> 「harness」在 2026 年有两个常见所指：DeepSeek 的开源运行时，以及 Harness.io 的企业交付平台。两者都重要，但含义不同。

#### DeepSeek Harness（`dsh`）

**是什么**：DeepSeek 2026 年 8 月开源的 MIT Agent 运行时（Node.js），口号「Everything is a Plugin」。模型适配、工具注册、会话日志、沙箱、UI、甚至 Agent Loop 本身都是可替换插件，基于 Cordis 插件框架，用 `cordis.yml` 组装。提供四种模式：Standard（完整编码 Agent）、Minimal（bash + 字符串替换编辑器）、Code（模型写 TS SDK）、Creator（插件实验）。支持约 40 家模型供应商，可把子任务委派给 Claude Code / Codex。沙箱是 OS 级（Linux bwrap + Landlock、macOS Seatbelt、Windows 受限 ACL），默认 fail-closed。会话日志 append-only，可恢复、分支、回放。公开报道称上线十天约 18.6 万 stars、2 万 forks，2026 年 9 月日活约 154 万、约 3.5 万第三方插件；仍是 developer preview，明确会有破坏性变更，且不接受外部代码贡献。

**强在哪**：
- **插件化最彻底**：运行时、UI、沙箱、Agent Loop 都可替换，扩展性极强。
- **工程正确性**：OS 级沙箱、append-only 日志、可回放、profile 化启动，和 StartNight 的「可恢复 / 可审计 / 最小权限」方向一致。
- **模型中立 + 生态爆发**：40 家供应商、插件市场、社区活跃。
- **价格**：MIT 免费，只有 token 成本。

**弱在哪**：
- **开发者工具，不是知识工作台**：没有文档阅读、划词、引用回跳、项目记忆的产品层。
- **preview 状态**：破坏性变更、不接受外部贡献，长期兼容性有风险。
- **插件安全**：插件以用户权限运行，生态越大，供应链风险越高。
- **没有证据语义**：日志可回放 ≠ 结论可核查。

#### Harness.io

企业 SDLC / Agent 交付平台，2026 年推出 Autonomous Worker Agents（沙箱、作用域凭据、策略、审计、按 Agent 的 token 成本）、收购 Augment Code 的 Cosmos / Auggie CLI / Code Context Engine，做「从想法到代码」的 Software Factory，以及 Agent DLC（AI Evals、AgentTrace、AI BOM）。它卖的是企业交付链路的治理，不是个人工作台。对 StartNight 的启示：**审计、评测、成本治理会成为企业采购的硬门槛**；个人版可以后置，但 Trace / 审计的数据结构要提前留对。

**对 StartNight 意味着什么**：
- **不要自建通用插件运行时**。DeepSeek Harness 已经把「插件化运行时」做成免费基础设施；StartNight 的内核应该是薄而稳的契约层，不是插件市场。
- **借它的工程范式**：append-only trace、OS 级沙箱、可回放、profile 化启动、fail-closed 默认值——这些和 v1.2/v1.3 的设计高度一致，可作为实现参考。
- **差异化只可能在它上面**：证据链、项目上下文、面向非开发者的交互。运行时本身不是生意。
- **警惕「harness 即产品」的叙事**：Anthropic / OpenAI / Moonshot 都在推 hosted harness，基础设施层会继续降价。

**威胁等级**：中。直接产品重叠低，但它会压低「运行时能力」的溢价，并可能通过插件生态向上吞工作台功能。

---

### 3.4 Claude：Cowork 抢桌面，Code 抢终端

#### Claude Cowork

**是什么**：Anthropic 2026 年 1 月推出的桌面知识工作 Agent，本质是「去终端的 Claude Code」：在 Claude Desktop（macOS/Windows）里跑，沙箱化文件夹/虚拟机，自主规划多步任务、并行子 Agent、执行代码和 shell、通过 MCP 连接 Microsoft 365 / Google Drive / Slack / Notion / Asana 等，支持定时任务和插件。删除文件必须许可，Auto 模式会拦截危险操作；会话可跑在云端，合上电脑也继续。含在 Pro $20 / Max $100–200 订阅里，无免费档；重度使用 token 消耗明显高于 Chat。

**强在哪**：
- **品牌 + 默认信任**：Anthropic 的安全叙事、订阅体系、桌面分发，直接覆盖非开发者。
- **真实桌面执行**：本地文件、浏览器、computer use、本地 MCP，和 StartNight 的「做」层正面重叠。
- **连接器生态**：M365 / Drive / Slack / Notion 等企业数据源开箱即用。
- **审批与沙箱**：删除需许可、Auto 模式、权限模式，比 OpenClaw 的默认姿态更保守。

**弱在哪**：
- **云端模型 + 订阅绑定**：不是本地优先；没有 BYO Key / Ollama 的原生路径；模型不可换。
- **证据仍是「操作记录」级**：有 trace、有 diff，但没有「这条结论由哪个片段支持/反驳/未找到」的语义。
- **项目上下文弱**：以文件夹/任务为单位，不是「一个项目跨文档/代码/表格的持久索引 + 规则 + 记忆」。
- **不可迁移**：会话不能共享，数据在 Anthropic 体系内；导出与换机不是一等公民。
- **成本不可控**：订阅内 token 限额，重度使用会推向 Max。

#### Claude Code

终端/IDE/Web 的代码 Agent，本地执行、MCP、Skills、子 Agent、Dynamic Workflows（可并行数百个子 Agent）、checkpoint/rewind、Chrome 集成。Pro/Max/API 计费，2026 年 6 月起 headless / Agent SDK 走独立额度池；另有 Managed Agents 托管运行时（token + $0.08/会话小时 + $10/千次网页搜索）。强在代码，弱在文档工作台与非技术用户；Claude-only 模型。

**对 StartNight 意味着什么**：
- **Cowork 是最危险的「桌面工作台」对手**：它已经有品牌、分发、沙箱、连接器和审批。StartNight 不能比「谁更能自动干活」，只能比「谁的结果更能核对、数据更能带走」。
- **Claude Code / Cowork 可作为执行器**：通过 MCP 或 A2A 把「改代码 / 跑脚本 / 操作浏览器」交给它们，StartNight 专注上下文与证据。这比自己实现执行层更快。
- **不要模仿订阅 + 云端锁定**：StartNight 的本地索引、BYO Key、可导出项目记忆，是对 Cowork 的直接反击。

**威胁等级**：**高**（Cowork，桌面知识工作）；中（Code，开发者执行）。

---

### 3.5 Codex：代码交付的强对手，不是文档工作台

**是什么**：OpenAI 的代码 Agent 家族：开源 Apache-2.0 的 Rust CLI、云端沙箱任务、IDE 扩展（VS Code / Cursor / Windsurf / JetBrains / Xcode）、Web、iOS、GitHub/GitLab PR 审查、GitHub Action、Codex SDK / `codex exec`。支持并行任务、子 Agent、默认 worktree、Skills、插件、MCP、hooks、定时自动化、语音输入；三种权限模式；`AGENTS.md` 分层上下文；Codex Security 做漏洞扫描。含在 ChatGPT Free/Go/Plus/Pro/Business/Edu/Enterprise 里，Plus $20、Pro $100–200、Business 约 $20/人/月；API Key 不含云功能。

**强在哪**：
- **交付闭环最完整**：计划 → 代码/测试 → PR → 响应 review，云沙箱异步跑，适合「派活」。
- **并行与 worktree**：多任务互不干扰，工程化程度高。
- **分发广**：ChatGPT 订阅直接带入，IDE/PR/CI 全触达。
- **安全扫描**：Codex Security 把漏洞扫描纳入交付链。

**弱在哪**：
- **代码中心**：文档、PDF、表格、跨格式项目不是它的场景。
- **证据语义弱**：diff 和 review 是代码级，不是 claim 级。
- **云端为主**：云任务数据离开本机；API Key 用不了云功能。
- **模型绑定**：GPT 家族，不可换。

**对 StartNight 意味着什么**：
- **代码项目里不要正面竞争**：Cursor / Claude Code / Codex 已经把「读代码、改代码、跑测试、提 PR」做透。
- **把 Codex 当执行后端**：StartNight 的「做」层可以把代码类任务委派给 Codex / Claude Code，自己保留任务编排、证据与审批。
- **StartNight 的项目上下文应覆盖「代码 + 文档」的混合场景**，这是 Codex 不做、WorkBuddy 弱的地方。

**威胁等级**：中。开发者「做」的强对手，但和「证据工作台」不在同一层。

---

### 3.6 WorkBuddy + ima.copilot：中国市场的最强分发

#### WorkBuddy

**是什么**：腾讯云 CodeBuddy 团队做的 AI 办公 Agent 工作台，2026 年 3 月 9 日正式上线，支持 Windows/macOS/鸿蒙。定位「帮你干活」：自然语言拆解任务、调用工具、自我校验，交付文档/表格/PPT/设计；有本地文件授权读写与批处理、百余专家、MCP + 自定义 Skills；微信/企微/QQ/飞书 IM 接入，小程序、云端 + 本机双模式；企业版、教育公益版；2026 年 10 月 29 日 Buddy One 套件打通腾讯文档/会议/网盘/ima，统一账号与积分池。模型接混元 Hy4、DeepSeek-V4、GLM-5.3、Kimi K3、MiniMax-M3 等。QuestMobile 口径 2026 年 9 月月活约 3235 万、月访问约 8534 万。个人版约 70–708 元/月（App Store 折扣价）或 99–999 元/月（媒体口径），企业版约 198–316 元/人/月。

**强在哪**：
- **分发无解**：微信/企微/QQ/飞书 + 小程序 + 桌面 + 鸿蒙，覆盖中国办公用户的全路径。
- **交付形态全**：文档、表格、PPT、设计、日报/周报、定时任务，用户要的「成品」它都给。
- **本地文件 + 云端任务**：双模式兼顾隐私与持续运行。
- **生态整合**：Buddy One 把腾讯文档/会议/网盘/ima 打成一套，切换成本高。
- **价格与免费额度**：体验版免费，获客门槛低。

**弱在哪**：
- **证据是硬伤**：多篇 2026 年实测显示，即使读本地文档、开本地模式，仍会编造数据、日期、人名、法条与「来源」；引用可能「真实但不支持结论」，URL 不可复核，同一来源重复计算，跨文档比对容易串档。15 来源研究报告两轮仍未过终审。
- **长文档/复杂 PDF 限制**：公开评测提到 12 页复合 PDF 有硬限制；长文合规写作、视频生成较弱。
- **云端账号 + 积分**：模型调用与账号体系在云端，按积分计费；敏感项目仍要信任腾讯云。
- **项目级混合上下文弱**：偏办公交付，代码理解依赖 CodeBuddy 生态；「需求文档 + 代码 + PDF + 表格」在一个项目里持续追问不是它的默认形态。

#### ima.copilot

腾讯的知识库产品（2024 年 11 月上线），2026 年 4 月推出 copilot Agent 模式、5 月全面开放；支持 20+ 格式、跨文件汇总、记忆四模块（Soul/User/Memory/Agent）、全场景浮窗感知、BYO API Key、SkillHub 约 3.5 万技能、微信生态分发。它抢的是「个人知识资产管理」，与 StartNight 的「项目上下文」正面重叠；但强在知识库与笔记，弱在执行、任务队列、代码与 claim 级证据。

**对 StartNight 意味着什么**：
- **中国市场不要比广度**：WorkBuddy 的渠道、交付形态、价格、生态整合，正面打必输。
- **它的弱点就是切口**：引用不可复核、引用不支持结论、跨文档串档、云端积分不透明——这些正是 claim 级证据 + 本地可控要解决的。
- **目标用户要选「愿意为可核查付费」的人**：尽调、研究、代码+文档评审、合规敏感团队；不是「要 PPT 的打工人」。
- **不要做 IM 集成**：WorkBuddy 已经用微信生态封死；StartNight 做也是边缘适配。

**威胁等级**：**最高**（中国市场分发与场景覆盖）；但**证据深度是可攻击的软肋**。

---

### 3.7 Manus：心智占位，不是同层对手

**是什么**：通用云端 Agent，沙箱 Linux VM、异步执行、Wide Research（100+ 并行子 Agent）、PPT/报告/网站交付、定时自动化、API。定价免费 300 credits/天，Pro 约 $20–200/月，Team 约 $20/座/月；积分消耗不透明是常见抱怨。云端为主，数据离开本机。

**判断**：它占住「一句话把事做完」的心智，但和 StartNight 的「可核查、本地、项目上下文」不在同一层。真正的威胁是**用户预期**：当用户习惯「一句话交付」，会追问 StartNight「为什么还要我核对」。回答只能是：**高风险/高价值的活，交付不等于可信；StartNight 卖的是可信，不是速度。**

**威胁等级**：中低（直接竞争），中（心智竞争）。

---

## 4. StartNight 的差异点还剩多少

| 差异点 | 还成立吗 | 谁在逼近 | 判断 |
|---|---|---|---|
| **claim 级证据**（支持/反驳/未找到、跨文件矛盾） | ✅ 仍成立 | NotebookLM 来源级、WorkBuddy 引用级、Cowork trace 级 | **唯一真正的空位**，但必须用实测证明准确率与延迟 |
| **跨格式项目上下文**（文档+代码+PDF+表格） | ⚠️ 收窄 | WorkBuddy/ima 办公文档强、Claude Cowork 文件夹强、Cursor/Codex 代码强 | 仍有「混合项目」缝隙，但要快 |
| **本地优先 + BYO Key** | ❌ 不再独特 | OpenClaw/Hermes/Cherry/AnythingLLM 都免费提供 | 只能是底座，不能是卖点 |
| **项目级持久记忆** | ⚠️ 收窄 | Hermes 分层记忆、ima 四模块、WorkBuddy 项目 | 需要「记忆 + 证据 + 可导出」组合才有差异 |
| **审批优先 + 可审计执行** | ✅ 有差异 | Cowork 有审批、Harness.io 有审计、OpenClaw 安全危机反衬 | 把「默认只读、写入看 diff、Trace 可回放」做成品牌 |
| **任务队列 / 后台执行** | ❌ 商品化 | WorkBuddy/Codex/Cowork/Hermes 都有 | 必须有，但不是差异 |
| **可迁移 / 可导出** | ✅ 弱竞争 | 大厂都锁定；开源方案可迁移但无项目语义 | 换机、导出、项目打包是真实痛点 |
| **中文办公生态** | ❌ 打不过 | WorkBuddy/ima 微信生态 | 不碰；可做「导入 WorkBuddy/ima 资料」的桥 |
| **价格透明** | ✅ 有机会 | 积分制/订阅制普遍不透明 | 本地 + BYO Key + 一次性买断/低成本订阅可讲 |

**一句话**：StartNight 不能再卖「我也能读、能问、能做、能记」；只能卖「**我证明给你看，而且数据你能带走**」。

---

## 5. 威胁排序与时间窗口

| 优先级 | 对手 | 为什么 | 应对 |
|---|---|---|---|
| **P0** | **WorkBuddy** | 中国分发、办公场景、免费获客；证据弱但补强快 | 不打广度；用 claim 级证据 + 本地可控切高价值场景 |
| **P0** | **Hermes Agent** | 本地 + 记忆 + 技能 + 任务 + 消息，理念最接近；开源免费 | 明确「个人助理 vs 项目证据工作台」；不做自动技能进化 |
| **P1** | **Claude Cowork** | 品牌、桌面、沙箱、连接器、审批；直接抢知识工作 | 打「模型可换、数据可带走、证据可核对」 |
| **P1** | **DeepSeek Harness** | 运行时商品化 + 插件生态，可能向上吞工作台 | 内核薄、契约稳；借工程范式，不自建插件市场 |
| **P2** | **OpenClaw** | 入口与执行底座；安全债重 | 集成（通道适配器），不竞争 |
| **P2** | **Codex / Claude Code** | 代码交付闭环强 | 当执行器；StartNight 做编排与证据 |
| **P3** | **Manus / ima** | 心智 / 知识库 | 不正面打；做导入与证据层 |

**时间窗口**：6–12 个月。理由：
- Claude Cowork 2026 年 1 月才 preview，功能仍在快速迭代；
- WorkBuddy 的引用问题已被公开实测反复指出，补强动力强；
- Hermes 的技能/记忆在快速演进，但「证据语义」不是它的路线；
- DeepSeek Harness 生态还在 preview，标准未定。
如果 12 个月内 claim 级证据没有可演示的准确率与延迟数据，这个空位会被「来源级引用 + 人工核对」的产品习惯填掉。

---

## 6. 战略建议

### 6.1 不做（更新版）

| 不做 | 理由 |
|---|---|
| 通讯中枢 / 多通道网关 | OpenClaw / Hermes 免费且更强；微信生态是 WorkBuddy 的护城河；v1.4 保持冻结 |
| 通用插件市场 / 运行时 | DeepSeek Harness 已商品化；StartNight 的插件应少而稳 |
| 通用办公交付（PPT/海报/报表） | WorkBuddy 的正面战场，打不过 |
| 代码编辑器 | Cursor / Claude Code / Codex 已封死 |
| 实时多人协同 / 文档 merge | Google Docs / Notion / Figma 的答案；只保留 Agent 产出合并 |
| 自动技能进化（默认开启） | Hermes 已占；审计风险高；StartNight 只做提案 + 审批 |
| 云端积分制 | 用户已被教育为不信任；本地 + BYO Key 更透明 |

### 6.2 必须做（M0-A 的竞争含义）

M0-A 的垂直切片——**打开文件 → 提问 → 带引用回答 → 验证 → Trace 落库**——恰好是对手最弱的一层。落地时加三个验收：

1. **Citation Support Rate**：随机抽取回答中的 claim，人工/规则判定「引用是否支持结论」，目标 ≥ 90%；「不支持」必须显式标注，不能伪装成支持。
2. **Not-Found 行为**：资料里没有答案时，必须说「未找到」，并给出已检索范围；不能编造来源。
3. **Trace 可回放**：每个结论能追到文件、片段、模型调用、验证结果；换机后可复现。

这三条比「多接 10 个模型」「多做 20 个技能」更能建立差异化。

### 6.3 集成而非对抗

| 能力 | 借谁 | 方式 |
|---|---|---|
| 消息入口（微信/Telegram/Slack） | OpenClaw / Hermes | 可选 channel adapter；不在 v0.1 |
| 代码修改 / 测试 / PR | Claude Code / Codex | MCP / A2A / CLI 调用；StartNight 管任务与审批 |
| 浏览器 / 桌面操作 | Claude Cowork / OpenClaw | 作为执行器；StartNight 保留证据与回滚 |
| 企业审计 / 评测 | Harness.io 的思路 | 借 AgentTrace / AI Evals 的数据模型，不接产品 |

原则：**StartNight 做「上下文 + 证据 + 审批 + 迁移」，执行交给更专业的 harness。**

### 6.4 定位与话术

- **不要**：「又一个全能 AI 工作台」「本地版 Manus」「开源 WorkBuddy」。
- **要**：「**先证明，再交付**的项目工作台」「每条结论都能回到原文，找不到就说找不到」「模型随便换，数据带得走」。
- **目标用户**：尽调/研究、代码+文档评审、合规敏感团队、愿意自带 Key 的独立开发者与小团队。
- **反例**：不要对「只想一键生成 PPT」的用户卖证据链，他们不是客户。

### 6.5 验证实验（两周内可做）

同一批混合资料（需求文档 + 代码 + PDF 财报 + Excel），让 5 个用户分别用 WorkBuddy、Claude Cowork、NotebookLM、Hermes、StartNight 原型完成同一任务：

1. 找到「某结论」的依据需要多久；
2. 引用是否支持结论（人工抽检 20 条）；
3. 资料没有答案时，是否承认「未找到」；
4. 是否愿意让它改文件 / 是否信任它的执行；
5. 换机/导出是否可行。

指标：**time-to-evidence**、**citation support rate**、**false-confidence rate**（编造但自信的比例）。这比功能清单更能决定定位。

---

## 7. 对 v2 判断的复核

| v2 判断 | 复核结果 | 说明 |
|---|---|---|
| 「不做多端同步与团队协作」与 v1.4 831 行预留矛盾 | **半成立** | 原话在「至少 v1」范围（`COMPETITIVE_ANALYSIS.md:245-251`）；v1.4 是「M6 预留、不排期、不进 v0.1」。真实问题是表述缺时间维度，补一句即可，不必重写 v1.4 |
| 831 行是「持续的税，收益为零」 | **不成立** | 代码零占位、v1.4 已冻结不 v1.5，没有代码税/迭代税；只有有限的文档维护税。现在压缩 831 行本身是负收益 |
| 「文档 merge 是伪需求」 | **部分成立** | 人-人实时协同确实不该做；但 Agent 产出合并是真需求，且 v1.4 的 `ActorRef` 三主体已覆盖。v1.4 也明确不做实时光标/评论，不是「押注文档 merge 替代实时编辑」 |
| 通讯中枢连预留都不必要 | **方向成立，结论过强** | OpenClaw/Hermes 已免费覆盖，但安全债重；StartNight 不该自建 hub，保留「channel adapter」边界即可。v1.4 冻结、不排期是正确的 |
| 漏了 ima / Manus / Dify / Coze / FastGPT / Cline | **成立** | 本文已补 ima、Manus、Harness、Claude Cowork；Dify/Coze/FastGPT 属 B 端自建平台，列入「参照系」 |
| OpenClaw 本机在跑 18789/18791 | **本机无法复现** | 当前机器无监听、无进程；可能是写作者另一台机器的状态。不作为论据，但 OpenClaw 的定位判断不受影响 |

**建议的文档动作**：
1. `docs/COMPETITIVE_ANALYSIS.md:251` 改为「v0.1–v1 不做多端同步与团队协作；M6 仅文档预留、不排期」，消除表面矛盾。
2. 保留 v1.4 冻结状态，不压缩、不重写、不新建 v1.5。
3. 把本文作为竞品基线，后续每季度更新一次矩阵；产品版本变化快，数字必须重新核。

---

## 8. 不确定性

- **版本与数字变化快**：OpenClaw / Hermes / DeepSeek Harness / Cowork / WorkBuddy 都在月更；本文数字是 2026-11 快照。
- **厂商自述 vs 第三方**：stars、克隆数、DAU、MAU、token 占比多为自述或第三方估算，口径不一；正式决策前以官方最新文档为准。
- **安全数字差异大**：OpenClaw 暴露实例有 13.5 万 / 27 万两种口径；技能缺陷比例 26% / 36% 来自不同研究；方向一致，绝对值需谨慎。
- **模型名混乱**：Claude / Codex 的模型代际在不同来源中不一致（Sonnet 4.5/5、GPT-5.x/6），本文只写「家族」，不押具体版本。
- **Manus 归属传闻不一致**：有「被 Meta 收购」「2026-09 恢复独立」等说法；不影响产品判断，但引用时需注明。
- **WorkBuddy 价格口径不一**：媒体原价与 App Store 折扣价不同；以官网为准。

---

## 9. 参考资料

### OpenClaw
- 官方文档与发布说明：<https://docs.openclaw.ai/releases/2026.10.10.md>
- 官方仓库：<https://github.com/OpenClaw/OpenClaw/releases>
- npm 包与许可证：<https://www.npmjs.com/package/openclaw/v/2026.11.1>
- FreshPorts 条目：<https://www.freshports.org/misc/openclaw/>
- 安全与架构分析：<https://cloud.tencent.cn/developer/article/2662339>
- 成本与 heartbeat 分析：<https://www.informatiquenews.fr/outil/openclaw-moltbot>
- Claude Cowork vs OpenClaw：<https://www.datacamp.com/zh/blog/claude-cowork-vs-openclaw>
- 安全争议与监管回应：<https://www.c114.net.cn/industry/66625.html>
- 受害案例与风险：<https://news.ycwb.com/ikimvkhtjk/content_54001868.htm>

### Hermes Agent
- 官方介绍：<https://hermes-agent.org/zh/about/>
- 与 OpenClaw 官方对比：<https://hermes-agent.nousresearch.com/compare/openclaw>
- 融资与估值：<https://www.dutchstartup.ai/en/news/nous-research-series-b-90-miljoen-hermes-agent-enterprise>
- 下载量与融资报道：<https://gigazine.net/amp/20261008-nous-research-fundraise/>
- 与 OpenClaw 的第三方对比：<https://charonhub.deeplearning.ai/hermes-agent-challenges-openclaw/>
- 三个 harness 框架对比：<https://cloud.tencent.cn/developer/article/2674122>

### DeepSeek Harness / Harness.io
- DeepSeek Harness 指南：<https://deepseek-usa.ai/guide/deepseek-harness/>
- 插件化设计报道：<https://www.digitaltoday.co.kr/en/view/93692/deepseek-harness-spreads-in-developer-community-all-functions-plug-in-based>
- 实测与局限：<https://www.kdnuggets.com/what-ive-learned-about-deepseek-harness>
- 仓库镜像：<https://github.com/namin/deepseek-harness>
- Cordis 插件教程：<https://deepseek-harness.github.io/deepseek-harness/en/develop/cordis-tutorial/index.md>
- Harness.io 2026 年 7 月更新：<https://www.harness.io/blog/shipped-in-july-2026>
- Harness.io Autonomous Worker Agents：<https://www.harness.io/press-and-news/harness-launches-autonomous-worker-agents-for-software-delivery>
- Harness.io 收购 Augment Cosmos：<https://www.harness.io/blog/harness-acquires-augment-code-cosmos>
- Harness Agent DLC：<https://www.techtarget.com/news/Harness-Agent-DLC-targets-AI-agent-development-gaps/857026/>

### Claude
- Claude Code 更新日志：<https://code.claude.com/docs/id/whats-new/2026-w27>
- Claude Cowork 首评：<https://simonwillison.net/2026/Jan/12/claude-cowork/>
- Cowork 计划与限制：<https://safeguard.sh/resources/blog/what-is-claude-cowork-availability-and-limits>
- Cowork 评测：<https://theaiagentindex.com/agents/claude-cowork>
- Claude Code vs Codex：<https://www.superblocks.com/blog/codex-vs-claude-code>

### Codex
- 官方文档：<https://developers.openai.com/codex>
- 评测与定价：<https://theaiagentindex.com/agents/openai-codex>
- 实践指南：<https://www.freecodecamp.org/news/the-codex-handbook-a-practical-guide-to-openai-s-coding-platform/>

### WorkBuddy / ima / Manus
- WorkBuddy 百科：<https://baike.baidu.com/item/WorkBuddy/67362053>
- WorkBuddy 官网：<https://cloud.tencent.cn/act/pro/workbuddy>
- WorkBuddy 企业版：<https://cloud.tencent.cn/developer/article/2705189>
- WorkBuddy 幻觉与引用实测：<https://cloud.tencent.cn/developer/article/2709676>
- WorkBuddy vs CodeBuddy：<https://cloud.tencent.com.cn/developer/article/2780641>
- WorkBuddy 案例集：<https://myworkbuddy.cloud/cases/aiyuanbao>
- ima 产品介绍：<https://developer.cloud.tencent.cn/techpedia/2613>
- ima 530 天与 Agent 形态：<https://www.ithome.com/0/944/819.htm>
- ima copilot 全面开放：<https://finance.sina.com.cn/wm/2026-05-25/doc-inhzamvn5905416.shtml>
- Manus 定价：<https://manus.im/pricing>
- Manus 评测：<https://futureagi.com/blog/manus-ai-comparison-2025/>

### 内部文档
- `docs/PRD.md`：定位、目标用户、里程碑
- `docs/COMPETITIVE_ANALYSIS.md`：上一版 AI 工作台分析
- `COMPETITIVE_ANALYSIS_V2_20261113.md`：补丁式判断（本文 §7 复核）
- `docs/DESIGN_VS_MARKET.md`：设计与市场逐项对比
- `docs/KERNEL_ARCHITECTURE_V1.3.md`：实现基线
