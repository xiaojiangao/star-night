# Changelog

All notable changes to StartNight are documented in this file.

## [0.1.0] — 2026-11-14

### Added

- 本地项目文件夹索引、检索、引用回跳、声明级核验与 Trace。
- React 三栏工作台：文件树、预览、对话、任务队列、设置、命令面板。
- Memory / AgentRuntime / MessageBus / Interaction / Verifier 内核。
- 单 Agent 与受控 Supervisor / Researcher / Reviewer。
- Provider profile：Mock、Ollama、DeepSeek 直连；Anthropic / OpenAI-compatible 实验性接入。
- 本地 FTS5 检索与可选 embedding（默认 `hash`，可显式启用 bge-m3 / OpenAI-compatible）。
- 知识库集合：项目集合默认检索；个人集合显示但默认不参与检索、导出与同步。
- 跨设备同步包、局域网直连、所有权 lease 与设备交接。
- Docking（通用 HTTP 工具 / Agent）、受控自进化、任务、待办、提醒、审计与 Kill switch。
- 数据库备份 / 校验 / 恢复到新目录；恢复失败与迁移失败自动回滚。
- Document Core（M1）：稳定 documentId、文档版本号与内容 Hash 分离、DocumentSession、内容寻址快照、路径改绑、工作区权限与 `documents/*` API。
- M4 文本编辑工作区：WorkspaceEditor（行号/选区/保存/撤销/重做/dirty/关闭保护）、EditReviewPanel（AI 指令、Diff 逐项接受拒绝、Apply/Verify/Save）、AI 提案生成端点（模型只给 find/replace，服务端精确定位原文）、多标签编辑器与预览切换。
- M3 AI 编辑事务后端：不可变 EditProposal、逐项审阅、部分接受、受控工作副本、独立 Verify（JSON/XML/CSV/JS 语法与证据时效）、显式 Save、幂等/恢复；尚无编辑器 UI/Diff 可视化/Task Workspace。
- 文本编辑核心（M2）：保留 UTF-8 BOM/UTF-16、CRLF/LF、末尾换行；乐观版本校验、外部修改拒绝、temp+fsync+原子替换保存、会话内撤销/重做；尚无编辑器 UI/Diff/AI 提案。
- 产品方向更新为 Personal AI Workspace / 万能 AI Agent 工作台；新增 `docs/PRODUCT_VISION.md`，重写 PRD/TECH_DESIGN 的定位、能力盘点与 Workspace Document Model/EditorAdapter/AI 编辑协议设计；明确当前代码尚无编辑/版本闭环。
- 独立文件发现：文件枚举、存在性、路径、格式、索引状态；未索引格式不再消失。
- 指定文件直接读取当前原文件；DOC/DOCX 明确标注不支持解析。
- 修改/删除/重命名后的旧索引不再作为当前证据；验证拆分为来源、引用、支持三个维度。
- Router 支持中文紧邻文件名；同名文件返回歧义候选，不再任意选取。
- Scope 可配置并显示，默认排除测试/临时/证据目录。
- 验证拆分为目标绑定、来源有效性、引用完整性、回答支持四维。
- 运行时身份返回 provider/configured/request/server-reported 字段；结论三态按结构化结果计算。
- Trace 记录 Router 决策与工具调用。
- 文件发现区分文件系统候选、Scope 允许与 Scope 排除；文件存在但被排除时返回 OUT_OF_SCOPE，不再误报 NOT_FOUND。
- 默认 Scope 只排除临时目录；test/fixtures/evidence 由用户配置决定。
- 显式完整路径可受控扩展 Scope 读取；扫描不完整时返回 SCAN_INCOMPLETE。
- 增加会话级 Pending Disambiguation：候选歧义后支持“第一个/第二个/取消/换一个/路径后缀”，读取前重新校验存在性与 Scope。
- UI 会话生成 sessionId；不同会话不继承候选，新问题取消旧 pending。
- 消歧候选与文件枚举按相对路径长度升序排列（同长度字典序），不按 mtime/时间排序。
- 新增文件打开动作与文件筛选：`打开t.md`、字面文件名 `打开t.md`、`打开第一个`、`哪个md是设计文档`。
- 更新检查/下载：签名 manifest（含 sequence、生效/过期时间、minCurrentVersion 防重放）、流式下载、SHA-256、Authenticode 与发布者指纹校验。
- 独立 Updater：应用目录之外运行、原子事务 journal、全局/安装目录/数据库迁移锁、应用目录备份 manifest+hash、真实 NSIS `/S /D=` 静默安装、崩溃恢复。
- 更新健康检查：无窗口随机端口实例、连续 `/api/health`、SQLite 完整性与 schema、崩溃窗口与重试。
- Windows 安装状态：更新前快照 Uninstall 注册表、快捷方式、卸载器/应用签名；回滚恢复并逐项校验，不一致进入 RECOVERY_REQUIRED。
- 更新失败回滚：恢复应用目录与 Windows 安装元数据，启动旧版本并健康检查；用户项目数据库不参与回滚。
- 可重复签名构建与 B3 NSIS E2E/故障注入脚本：安装器强杀、Updater 强杀、回滚强杀、权限不足、磁盘满、卸载竞争。
- 数据库迁移锁：每个项目数据库迁移使用独立文件锁，不与更新安装目录锁混用。
- 打开动作目标优先：`打开t.md` 指向 `t.md`，不会被字面文件 `打开t.md` 抢占。
- 记录当前会话最近打开文件，支持“我上次打开是哪个”；“未完成”明确不猜测。
- 桌面版持久化最近项目与 lastRoot；固定桌面端口保持 localStorage；启动自动进入上次项目。
- `设计文档在哪` 走文件搜索；随后 `打开` 使用上一次搜索结果，唯一命中直接打开，多命中消歧。
- 新增连续对话测试设计：歧义序号、连续序号、搜索后打开、最近打开、删除/Scope 变化、会话隔离与 TTL。
- 自签名 Windows 便携版与 NSIS 安装包；发布签名脚本。

### Changed

- v0.1 功能冻结：不引入 MCP / A2A / M6，不预建空模块。
- 云端模型与云端 embedding 默认不启用；Provider 密钥只保存在本机加密配置。
- 个人集合默认隔离：全局搜索、问答、导出、同步均只使用项目集合。
- 备份不包含源文件、Provider 密钥或外部个人集合源文件。

### Fixed

- Electron 升级到 45，恢复 `node:sqlite` 可用性。
- 健康检查缺少 schema 版本导入导致的 500。
- 个人集合默认导出/同步泄漏。
- 设置面板首次自动选择云端模型的问题。
- 迁移失败时数据库可能停留在半迁移状态（现为自动恢复迁移前快照）。
- 大型项目索引在写入队列满时丢弃文件写入和完成标记，导致进度卡在 100%；现改为背压等待。
- 桌面版首次启动不再把安装目录当作项目扫描。

### Known issues

- 真实 1000+ 文件项目与 bge-m3 的发布级证据仍待补。
- Anthropic / OpenAI-compatible 缺凭证场景记 BLOCKED，不属 v0.1 承诺范围。
- 1GiB 同步传输峰值内存随文件近似线性增长；低内存机器表现待评估。
- 自签名证书需手动导入信任；首次信任、证书更新与更新包签名校验流程仍在完善。
- 备份未加密、无自动定时策略；备份目录应按敏感数据保护。
- 完整 WCAG 人工审计未完成。
