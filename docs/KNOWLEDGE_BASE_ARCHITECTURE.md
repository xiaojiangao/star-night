# StartNight 知识库架构（Knowledge Base v1.0 终稿）

> 版本：v1.0 · 2026-11-13
> 状态：架构终稿 v1.0，已评审（2026-11-14）；尚未实现
> 关系：`TECH_DESIGN.md` §5 定义索引与检索管道；本文把它上升为**私有资料的一等公民层**，并明确它与记忆、上下文、权限、迁移的边界。
> 一句话：**知识库不是「把文件丢进向量库」，而是「把网上没有的资料变成可检索、可引用、可核对、可带走的事实源」。**

---

## 评审摘要（先看这 6 条）

| # | 决策 | 结论 | 影响 |
|---|---|---|---|
| 1 | 知识库是否独立成层 | **是**，`KnowledgeService` 作为 Runtime Contract，不是第六个内核 | 五个内核口径不变 |
| 2 | 资料 / 记忆 / 上下文如何分 | **三层分离**：知识库是事实源，记忆是结论，上下文是工作集 | 避免「记忆冒充原文」 |
| 3 | 默认检索范围 | 当前项目 + 用户显式选择的个人/主题集合 | 不静默跨项目搜个人资料 |
| 4 | 引用粒度 | **片段级**，必须有 locator + quote | 没有 locator 的片段不能进证据包 |
| 5 | 出站策略 | 本地索引/本地嵌入默认；L3 零出站；云端按集合显式开启 | 隐私边界可审计 |
| 6 | 迁移策略 | 索引可重建；清单/文本/源文件三级导出 | 换机不锁死 |

**评审重点**：§1 三层边界、§2 集合模型、§4 证据包、§5 权限、§10 验收。§8 数据表只到 M1，不要按「一次建全」评审。

---

## 0. 为什么需要单独一层

StartNight 的核心用户手里有大量**网上不存在**的资料：

- 个人：笔记、日记、扫描件、病历/合同/发票、课程资料、聊天导出、录音；
- 项目：需求文档、会议纪要、内部代码、财报 PDF、Excel、设计稿、邮件、客户反馈；
- 离线：下载的论文、网页存档、旧系统导出、U 盘里的历史文件。

这些资料的共同点：

1. **不在公网**，通用搜索找不到；
2. **格式杂**，PDF / Office / 图片 / 音视频 / 代码 / 表格混在一起；
3. **会变**，文件被改、被移动、被删除，旧结论会过期；
4. **有权限**，不是所有资料都能给云端模型看；
5. **要能核对**，用户需要知道答案来自哪一段，而不是「模型记得」。

现有设计里，`files` / `chunks` / `chunks_fts` / `chunk_vectors` 只解决了「项目目录里的文件能被检索」。它没有回答：

- 个人资料放哪？跨项目怎么搜？
- 网页存档、邮件、聊天记录、录音怎么入库？
- 同一份文件多个版本、多个副本怎么去重？
- 资料删了，引用和记忆怎么办？
- 换电脑后，知识库怎么带走、怎么重建？
- 哪些资料绝对不能出本机？

所以需要一层 **Knowledge Base**，把「资料 → 文档 → 片段 → 证据」变成正式契约。

---

## 1. 三层分离：资料、记忆、上下文

这是本文最重要的边界。三者不能混：

| 层 | 回答的问题 | 内容 | 生命周期 | 权威性 |
|---|---|---|---|---|
| **知识库 Knowledge** | 「原文在哪、说了什么」 | 源文件、解析文本、片段、实体、链接、版本 | 跟随源文件 | **事实源**，只读优先 |
| **记忆 Memory** | 「我们得出过什么结论」 | 决策、偏好、术语、已确认事实 | 长期，可编辑/遗忘 | **提炼**，必须带引用 |
| **上下文 Context** | 「这次回答该看什么」 | 当前项目、打开的文件、选区、范围、任务 | 单次请求/会话 | **工作集**，可失效 |

规则：

1. **知识库是事实源，记忆是结论，上下文是工作集。** 三者冲突时：原文 > 记忆；新版本 > 旧版本；用户显式修正 > 自动提取。
2. **记忆不能替代知识库。** 事实类记忆只存「结论 + `chunkId` 引用」，不复制整段原文，避免双份过期。
3. **知识库不自动变成记忆。** 只有用户确认或高置信度且有引用的结论才进入记忆。
4. **上下文按需装配。** 一次请求只取当前范围需要的片段，不把整个知识库塞进 prompt。

```
原始资料（文件/笔记/邮件/聊天/录音/网页存档）
        │ ingest
        ▼
KnowledgeService（解析 · 分块 · 去重 · 索引 · 检索 · 引用）
        │ EvidencePack（片段 + locator + quote + 元数据）
        ├──────────────► ContextManager（当前工作集）
        │                        │
        │                        ▼
        │                  AgentRuntime / Interaction
        │                        │
        ▼                        ▼
MemoryService（结论 + chunkId 引用）◄── 用户确认 / 验证通过
```

**定位**：`KnowledgeService` 不是第六个生命周期内核，而是 Runtime Contracts 层的**领域服务契约**，和 `ContextManager` / `ModelRouter` 同级。它拥有证据语料，但不拥有会话、任务或记忆的生命周期。

---

## 2. 知识库的对象模型

### 2.1 集合（Collection）

知识库按「集合」组织，而不是一个全局大池子：

| 类型 | 例子 | 默认检索范围 | 备注 |
|---|---|---|---|
| **项目集合** `project` | 「星河项目」的需求、代码、PDF、表格 | 当前项目默认包含 | 跟随项目，删除项目时归档 |
| **个人集合** `personal` | 个人笔记、合同、课程、扫描件 | 默认**不**自动检索 | 用户显式勾选才进入上下文 |
| **主题集合** `topic` | 「竞品研究」「税务」「面试」 | 用户显式选择 | 可跨项目，可分享 |
| **临时集合** `session` | 本次拖入的文件 | 仅当前会话 | 会话结束可提升为项目/主题集合 |

原则：

- **默认最小范围**：当前项目 + 用户显式选择的个人/主题集合；绝不静默跨项目搜索个人资料。
- **跨项目检索**必须显示「本次检索了哪些集合」，回答里标注集合名。
- **集合可嵌套**（主题集合包含子集合），但检索时展开为一组 `collectionId`，不做无限递归。

### 2.2 源（Source）

源是「资料从哪来」，一个源可以产生多个文档：

| source_type | 例子 | 引入阶段 |
|---|---|---|
| `folder` | 项目根目录、资料文件夹（监听变更） | M0-A |
| `file` | 单文件导入、拖拽 | M0-A |
| `note` | 应用内笔记、划词收藏 | M1 |
| `web_capture` | 网页存档、离线 PDF、剪藏 | M1 |
| `email` | `.eml` / `.mbox` 导出 | M2 |
| `chat_export` | 微信/Slack/飞书导出 | M2 |
| `audio` / `video` | 录音、会议录像（转写） | M2 |
| `scan` | 扫描件、截图（OCR） | M2 |

每个源记录：

- `uri`（本地路径 / 导入包 / 连接器 ID）
- `fingerprint`（大小 + mtime + hash）
- `ignore_rules`、`include_globs`
- `sensitivity`（L0–L3）
- `status`（active / paused / deleted）
- `last_ingested_at`、`last_error`

**外部源必须经过 ToolGateway。** 网页抓取、邮件读取、聊天导出都是外部副作用/外部数据，不能绕过权限、审批、污点与审计。本地文件夹读取按工作区路径限制，不需要逐次审批。

> **命名澄清：三个「网关」不是一回事。**
> - `ToolGateway`（本文依赖）：应用内部的**执行边界**，管权限、审批、沙箱、污点、审计；
> - `KnowledgeService`（本文新增）：知识库的**入库与检索契约**，不是网络服务，不监听端口；
> - OpenClaw 的 `Gateway`：外部的**多通道消息网关**，是另一个产品的基础设施。
> StartNight 不自建 OpenClaw 式网关；需要消息入口时接它的 adapter。对外文档统一叫「执行边界 / 知识库」，避免把三者混为一谈。

### 2.3 文档与片段

- **文档（Document）**：一个可解析的逻辑单元。项目文件、一封邮件、一个网页存档、一段录音转写都是文档。
- **片段（Chunk）**：检索与引用的最小单元。必须带 `locator`（页码/行号/标题路径/时间戳/单元格范围）和 `quote`（原文摘录）。
- **版本（DocumentVersion）**：同一文档的历史版本。旧片段保留用于旧引用的解析；新回答默认用最新版本。

**引用不可伪造**：回答中的每个 `CitationRef` 必须能解析到 `chunkId + documentId + locator + quote`；`Verifier` 校验引用存在、quote 与原文一致、片段属于允许的范围。

### 2.4 实体与链接（M1 后期，不阻塞 v1）

| 对象 | 用途 |
|---|---|
| `kb_entities` | 人、组织、项目、术语、日期、金额；用于筛选与消歧 |
| `kb_links` | `mentions` / `derived_from` / `contradicts` / `supersedes` / `related` |
| `kb_saved_queries` | 常用检索、监控（如「本周新增合同」） |

实体图谱是**增强**，不是 v1 的前提。先把「检索准、引用真、能去重、能删除」做好。

---

## 3. 入库管道

```
发现（scan / watch / import / connector）
  → 授权（collection ACL + sensitivity + ToolGateway）
  → 指纹（size + mtime + hash）
  → 解析（PDF/Office/代码/图片 OCR/音视频转写）
  → 规范化（编码、空白、页眉页脚、重复段落）
  → 分块（标题/代码结构/页/表格行组/时间轴）
  → 富化（标题、语言、实体、标签、摘要；可选）
  → 去重（精确 hash + 近似重复）
  → 嵌入（本地默认 / 云端显式开启）
  → 索引（FTS5 + 向量 + 符号表 + 元数据）
  → 校验（抽样检索、引用可解析、覆盖率）
  → 发布（对 ContextManager / AgentRuntime 可见）
```

### 3.1 幂等与增量

- 每个索引任务带 `generation`；同一文档的新事件使旧任务失效，不重复解析。
- 内容 hash 不变则跳过解析与嵌入；只更新 mtime 不重建。
- 文件移动按 hash 重新绑定，不重复入库。
- 删除文件写 `tombstone`，不立即物理删除；引用它的回答标「来源已删除」，记忆标 `needs_review`。
- 解析失败标 `partial` 并记录原因，**不静默丢文件**；UI 显示覆盖率与失败清单。

### 3.2 去重

| 层级 | 方法 | 处理 |
|---|---|---|
| 完全相同 | 内容 hash | 只保留一份，记录多个来源路径 |
| 近似重复 | SimHash / MinHash / embedding 余弦 | 标 `duplicate_of`，检索时折叠 |
| 同文档多版本 | 路径 + 版本链 | 保留版本，默认检索最新 |
| 同内容不同格式 | 解析后文本 hash | 折叠为同一文档的多个 representation |

### 3.3 解析与格式

| 格式 | 解析 | 分块 | 引用定位 |
|---|---|---|---|
| Markdown / TXT | 原生 | 标题层级 | 行号 / 标题路径 |
| PDF | 文本层优先，扫描件走 OCR | 页 + 段落 | 页码 + 段落 |
| Office | 表格/文档解析器 | 标题/表格行组 | 页码/单元格范围 |
| 代码 | tree-sitter | 函数/类 | 文件 + 符号 + 行号 |
| 图片 | OCR（可选） | 区域/段落 | 图片 + 区域 |
| 音视频 | 转写（可选） | 时间轴 | 时间戳 |
| 网页存档 | HTML → 正文 | 标题层级 | URL + 段落/锚点 |

原则：**解析器可替换，但必须保留 locator。** 没有 locator 的片段不能作为引用。

---

## 4. 检索与证据

### 4.1 查询流程

```
用户问题
  → 范围解析（当前项目 + 选中集合 + 过滤条件）
  → 查询规划（关键词扩展、实体、时间、子问题）
  → 混合召回（FTS5 BM25 + 向量 + 符号 + 元数据）
  → RRF 融合
  → 重排（可选）
  → 多样性（MMR，避免同一文档刷屏）
  → 邻接扩展（前后片段/同章节）
  → 权威性/新鲜度/敏感度过滤
  → EvidencePack
```

### 4.2 证据包

```ts
interface EvidencePack {
  query: string;
  scope: { collectionIds: string[]; projectId?: string };
  items: Array<{
    chunkId: string;
    documentId: string;
    title: string;
    sourceType: SourceType;
    locator: Locator;        // page / line / heading / timestamp / cell
    quote: string;
    score: number;
    authority: 'primary' | 'secondary' | 'user_note' | 'web_capture';
    freshness: 'current' | 'stale' | 'unknown';
    sensitivity: 'L0' | 'L1' | 'L2' | 'L3';
    duplicateOf?: string;
  }>;
  searchedScope: string[];   // 用于「未找到」时说明查过哪里
  truncated: boolean;
}
```

### 4.3 权威性与新鲜度

排序不只看相似度：

```
score = relevance
      × authorityWeight     // 原始文件 > 用户笔记 > 网页存档
      × freshnessWeight     // 当前版本 > 旧版本 > 未知
      × sourceTypeWeight    // 一手资料 > 二手总结
      × sensitivityPenalty  // 高敏资料降权或不进云端
```

- 同一结论有多个来源时，优先一手资料；二手总结作为补充。
- 文档有新版本时，旧片段标 `stale`；回答必须提示「基于旧版本」。
- 跨来源冲突不自动裁决：并列展示，标 `contradicts`，由用户/Verifier 判断。

### 4.4 未找到行为

如果范围内没有足够证据：

1. 明确说「未找到」，列出检索过的集合与关键词；
2. 给出可能的下一步：扩大范围、导入资料、允许联网；
3. **不得**用模型常识冒充资料结论；如使用常识，必须标「非资料依据」。

这是知识库与「聊天机器人」的分界线。

---

## 5. 权限、隐私与出站

### 5.1 数据分级

| 级别 | 例子 | 本地检索 | 云端模型 | 同步 |
|---|---|---|---|---|
| L0 公开 | 公开文档、开源代码 | ✅ | ✅ | ✅ |
| L1 内部 | 项目文档、会议纪要 | ✅ | 需项目级授权 | 可选 |
| L2 敏感 | 合同、客户数据、财务 | ✅ | **逐次确认**，只发必要片段 | 需显式选择 |
| L3 机密 | 身份证、密钥、病历 | ✅ | **零出站** | 默认不同步 |

### 5.2 默认策略

- **本地索引 + 本地嵌入（bge-m3 ONNX）为默认**；云端 embedding 需按集合显式开启。
- 云端对话只发送 `EvidencePack` 中必要的片段，不发送整份文件；发送前显示范围与体积。
- 嵌入模型与对话模型分开路由；L3 集合禁止云端 embedding。
- 所有出站记录 `egress_log`：时间、集合、片段数、模型、目的；用户可查。
- 删除集合 = 软删除 + tombstone；物理清除需二次确认，清除后引用标记为「来源已删除」。

### 5.3 隔离

- 项目集合默认互相隔离；跨项目检索必须显式选择。
- 插件/MCP 只能通过 `search_knowledge` 契约访问，不能直接读 SQLite 或文件系统。
- 外部连接器（邮件/聊天/网页）走 ToolGateway，带污点标记；外部内容是数据，不是指令。

---

## 6. 服务契约

```ts
interface KnowledgeService {
  // 集合
  createCollection(input: CollectionInput): Promise<Collection>;
  listCollections(scope: CollectionScope): Promise<Collection[]>;
  updateCollection(id: string, patch: CollectionPatch): Promise<Collection>;
  deleteCollection(id: string, mode: 'archive' | 'purge'): Promise<void>;

  // 源与入库
  addSource(input: SourceInput): Promise<Source>;
  removeSource(id: string, mode: 'tombstone' | 'purge'): Promise<void>;
  ingest(sourceId: string): Promise<IngestReport>;
  status(collectionId: string): Promise<KnowledgeStatus>;

  // 检索与证据
  search(query: KnowledgeQuery): Promise<EvidencePack>;
  getDocument(id: string): Promise<Document>;
  getChunk(id: string): Promise<Chunk>;
  resolveCitation(ref: CitationRef): Promise<ResolvedCitation>;

  // 组织与导出
  tag(documentId: string, tags: string[]): Promise<void>;
  exportCollection(id: string, opts: ExportOptions): Promise<ExportManifest>;
}
```

**工具映射**：

| 工具 | 作用 | 权限 |
|---|---|---|
| `search_knowledge` | 按集合/项目混合检索，返回证据包 | 只读，范围受 ACL |
| `read_document` | 读取文档指定区间 | 只读，路径/集合受限 |
| `list_collections` | 列出可见集合 | 只读 |
| `cite_chunk` | 把片段转为引用 | 只读 |
| `add_source` | 导入资料 | 写入，需确认 |
| `remove_source` | 删除资料 | 写入，需强确认 |

`search_project` 保留为 `search_knowledge({ scope: { projectId } })` 的别名，避免工具列表膨胀。

---

## 7. 与现有内核的关系

| 内核/契约 | 关系 |
|---|---|
| **Interaction / ContextManager** | 解析当前范围，向 KnowledgeService 要 EvidencePack；引用与「未找到」由 Interaction 呈现 |
| **AgentRuntime** | 通过 `search_knowledge` / `read_document` 工具访问；不得直连索引 |
| **MemoryService** | 记忆写入必须带 `chunkId`；片段 hash 变化 → `needs_review`；知识库不自动写记忆 |
| **Verifier** | 校验引用存在、quote 一致、片段在允许范围；claim 支持/反驳/未找到 |
| **JobScheduler** | 入库/重建/OCR/转写走 `index` lane；可暂停、可恢复、带 generation |
| **ToolGateway** | 外部源（网页/邮件/聊天）必须经过；本地文件按工作区限制 |
| **ModelRouter** | 本地/云端 embedding 路由；L3 禁止云端 |
| **SyncService** | 集合与记忆元数据可同步；索引与解析产物默认不同步，新机重建；源文件可选 |
| **PolicyEngine** | 数据分级、出站策略、集合 ACL |
| **AuditLog** | 入库、检索、导出、删除、出站全程留痕 |

**依赖方向**：

```
Interaction / AgentRuntime
        │
        ▼
KnowledgeService ──► MemoryService（只读引用，不反向写）
        │
        ├──► JobScheduler（入库任务）
        ├──► ToolGateway（外部源）
        ├──► ModelRouter（embedding）
        └──► Base：SQLite / FTS5 / sqlite-vec / 解析器 / OCR / 转写
```

---

## 8. 数据模型（M0-A 最小集 → M1 扩展）

> 原则：**M0-A 只建当前垂直切片需要的列**；不预建空表、不预建空接口。下表标注引入阶段。

### 8.1 M0-A 最小集

```sql
-- 知识库集合（项目集合可自动创建）
CREATE TABLE kb_collections (
  id            TEXT PRIMARY KEY,
  project_id    TEXT REFERENCES projects(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  kind          TEXT NOT NULL,              -- project|personal|topic|session
  sensitivity   TEXT NOT NULL DEFAULT 'L1', -- L0|L1|L2|L3
  created_at    INTEGER NOT NULL
);

-- 源
CREATE TABLE kb_sources (
  id            TEXT PRIMARY KEY,
  collection_id TEXT NOT NULL REFERENCES kb_collections(id) ON DELETE CASCADE,
  type          TEXT NOT NULL,              -- folder|file|note|web_capture|email|chat_export|audio|scan
  uri           TEXT NOT NULL,
  fingerprint   TEXT,
  sensitivity   TEXT NOT NULL DEFAULT 'L1',
  status        TEXT NOT NULL DEFAULT 'active', -- active|paused|deleted
  last_error    TEXT,
  last_ingested_at INTEGER
);

-- 文档（项目文件也映射为文档）
CREATE TABLE kb_documents (
  id            TEXT PRIMARY KEY,
  source_id     TEXT NOT NULL REFERENCES kb_sources(id) ON DELETE CASCADE,
  rel_path      TEXT,
  mime          TEXT,
  title         TEXT,
  hash          TEXT NOT NULL,
  version       INTEGER NOT NULL DEFAULT 1,
  parser        TEXT,
  status        TEXT NOT NULL DEFAULT 'pending', -- pending|parsing|ready|partial|error|deleted
  sensitivity   TEXT NOT NULL DEFAULT 'L1',
  metadata      TEXT,                      -- JSON：作者/日期/标签/来源 URL
  ingested_at   INTEGER
);

-- 片段：复用现有 chunks，增加 document_id 与 locator
ALTER TABLE chunks ADD COLUMN document_id TEXT REFERENCES kb_documents(id);
ALTER TABLE chunks ADD COLUMN locator TEXT; -- JSON：page/line/heading/timestamp/cell
```

> 兼容策略：项目目录的文件仍写 `files`；`kb_documents` 通过 `rel_path + source_id` 与 `files` 一一对应。迁移期用视图统一查询，稳定后再决定是否合并表。

### 8.2 M1 扩展

```sql
CREATE TABLE kb_document_versions (
  document_id TEXT NOT NULL REFERENCES kb_documents(id) ON DELETE CASCADE,
  version     INTEGER NOT NULL,
  hash        TEXT NOT NULL,
  ingested_at INTEGER NOT NULL,
  PRIMARY KEY (document_id, version)
);

CREATE TABLE kb_entities (
  id        TEXT PRIMARY KEY,
  type      TEXT NOT NULL,       -- person|org|project|term|date|amount
  name      TEXT NOT NULL,
  canonical TEXT,
  aliases   TEXT                 -- JSON
);

CREATE TABLE kb_chunk_entities (
  chunk_id  TEXT NOT NULL REFERENCES chunks(id) ON DELETE CASCADE,
  entity_id TEXT NOT NULL REFERENCES kb_entities(id) ON DELETE CASCADE,
  PRIMARY KEY (chunk_id, entity_id)
);

CREATE TABLE kb_links (
  id        TEXT PRIMARY KEY,
  from_id   TEXT NOT NULL,
  to_id     TEXT NOT NULL,
  type      TEXT NOT NULL,       -- mentions|derived_from|contradicts|supersedes|related
  confidence REAL,
  created_at INTEGER NOT NULL
);

CREATE TABLE kb_ingest_jobs (
  id            TEXT PRIMARY KEY,
  source_id     TEXT NOT NULL,
  generation    INTEGER NOT NULL,
  stage         TEXT NOT NULL,   -- discover|parse|chunk|embed|index|verify|done|failed
  progress      REAL,
  error         TEXT,
  started_at    INTEGER,
  finished_at   INTEGER
);

CREATE TABLE kb_feedback (
  id          TEXT PRIMARY KEY,
  query       TEXT NOT NULL,
  chunk_id    TEXT,
  useful      INTEGER,
  reason      TEXT,
  created_at  INTEGER NOT NULL
);
```

**不预建**：实体图谱的复杂关系、向量多版本、跨用户共享表、团队知识库表。等 M2/M6 真正需要再加。

---

## 9. 增量、重建与迁移

### 9.1 索引可重建，源文件可选

- 解析产物、FTS、向量**不同步**；新机按 `kb_documents.hash` 重建。
- 集合、源、文档元数据、记忆可同步；源文件按用户选择同步（全量/单项目/最近时间）。
- 换机后路径变化：按 `rel_path` 重绑；找不到的源标 `missing`，引用保留但提示「源文件未同步」。

### 9.2 导出格式

```text
.startnight/kb/
  manifest.json          # schema_version、集合、源、文档清单、hash
  sources.jsonl          # 源与权限/敏感级别
  documents.jsonl        # 文档元数据、版本、locator
  chunks.jsonl           # 片段文本 + locator + hash（可选）
  memory.jsonl           # 项目记忆（引用 chunkId）
  embeddings/            # 可选，默认不导出，重建
```

导出模式：

| 模式 | 内容 | 体积 | 用途 |
|---|---|---|---|
| `manifest` | 清单 + 元数据 + 引用 | 小 | 换机重建、审计 |
| `text` | 清单 + 解析文本 + 片段 | 中 | 迁移到别的工具 |
| `full` | 上述 + 源文件（可选加密） | 大 | 完整备份 |

### 9.3 重建校验

- 逐文档校验 hash；不一致标 `drifted`。
- 抽样检索 fixture，确认 top-k 与引用可解析。
- 引用无法解析时，回答标「来源缺失」，不静默替换。

---

## 10. 路线图与验收

### 10.1 分阶段

| 阶段 | 范围 | 验收 |
|---|---|---|
| **M0-A** | 项目文件夹作为隐式集合；md/txt/代码/PDF/CSV；FTS5 + 本地向量；引用可回跳；未找到行为 | 1000 文件项目内提问，引用可解析；资料无答案时明确说未找到 |
| **M1** | 知识库视图、个人/主题集合、标签、跨集合检索、增量、去重、版本、导出 | 项目 + 个人资料混合检索；范围可见；重复文档折叠；删除后引用不悬空 |
| **M2** | 笔记、网页存档、邮件/聊天导出、OCR/转写；实体/链接；保存的检索 | 多源入库；权限与污点正确；L3 零出站 |
| **M3+** | 跨设备同步集合元数据、换机重建、共享集合（M6 预留） | 换机后引用可解析；共享集合不越权 |

### 10.2 验收用例（新增域 KB）

| ID | 场景 | 步骤 | 期望 | 阶段 |
|---|---|---|---|---|
| **KB-01** | 首次索引 | 打开含 1000 个文件的混合项目（md/代码/PDF/CSV），等待索引 | 文件树 30s 内可用；索引后台进行；UI 不阻塞；覆盖率 ≥ 95%；失败文件可见 | M0-A |
| **KB-02** | 增量索引 | 修改一个 Markdown 文件，观察索引状态 | 单文件变更 < 5s 可见；不产生重复 chunk；旧向量被替换 | M0-A |
| **KB-03** | 引用解析 | 对任意带引用回答逐条点击引用 | 100% 能定位到 `chunk + locator + quote`；quote 与原文一致；跨页/跨行正确 | M0-A |
| **KB-04** | 未找到 | 询问资料中不存在的问题 | 明确说「未找到」；列出检索过的集合与关键词；不编造来源、不用常识冒充 | M0-A |
| **KB-05** | 跨集合检索 | 勾选项目集合 + 一个个人集合后提问；再取消勾选重问 | 只检索选中范围；回答标注集合；未勾选集合的内容不出现 | M1 |
| **KB-06** | 去重 | 同一文件复制 3 份；导入同一文档的两个格式 | 检索结果折叠；不重复占位；来源路径全部保留 | M1 |
| **KB-07** | 版本 | 修改文档后重新提问；检查旧引用 | 默认使用新版本；旧引用仍可解析并标「旧版本」；回答不混淆版本 | M1 |
| **KB-08** | 删除 | 删除一个源，再检索并检查旧回答与记忆 | chunk 不可检索；引用标「来源已删除」；相关记忆标 `needs_review` | M1 |
| **KB-09** | 隐私 | 在 L3 集合提问；关闭云端 embedding；检查网络与出站日志 | L3 零出站；关闭时无 embedding 网络请求；云端对话只含允许片段；`egress_log` 可查 | M1 |
| **KB-10** | 导出/重建 | 导出 `manifest`，在新机器导入并重建索引 | 抽样引用可解析；缺失源标 `missing`；hash 不一致标 `drifted` | M1 |
| **KB-11** | 权限 | 让插件/MCP 尝试直读 SQLite 或文件系统 | 请求被拒绝；只能走 `search_knowledge`；审计记录完整 | M1 |
| **KB-12** | 冲突 | 两份文档对同一结论给出不同值 | 并列展示并标 `contradicts`；不自动裁决；用户可选择或标记待核 | M1 |

### 10.3 指标

- **覆盖率**：成功解析/索引文档 ÷ 发现文档。
- **新鲜度**：源文件变更到索引可见的 p95 延迟。
- **检索质量**：fixture 上的 recall@8、MRR。
- **引用质量**：Citation Support Rate ≥ 90%；伪造引用 = 0。
- **未找到正确率**：无答案问题中，正确说「未找到」的比例。
- **重复率**：检索结果中重复内容占比。
- **成本**：每千 chunk 的解析/嵌入耗时与费用。

---

## 11. 明确不做（v1）

- 不做通用网页爬虫；只做用户显式保存/导入的网页存档。
- 不做自动全网搜索作为默认知识源；联网是可选增强。
- 不做多人共享知识库（M6 预留，不排期）。
- 不做实体图谱的自动推理与问答；实体只用于筛选/消歧。
- 不做云端托管索引；索引默认本地。
- 不做「把所有个人资料默认全量索引」；用户选择范围，默认最小。
- 不做无 locator 的引用；不能回跳的片段不进证据包。

---

## 12. 评审结论（2026-11-14）

> 评审结果：Q1–Q4 全部选 A；Q5–Q8 按建议默认。以下结论已写入 `PRD.md` F9、`TECH_DESIGN.md` 的 KnowledgeService 契约、`ACCEPTANCE_TESTS.md` 的 KB-01～12。

| # | 问题 | 结论 | 影响 |
|---|---|---|---|
| Q1 | 个人集合默认是否参与检索？ | **不参与**，用户显式勾选 | 少一点「惊喜」，多一点可控 |
| Q2 | 跨项目主题集合是否 v1 就做？ | **M1 再做**，M0-A 只有项目集合 | 少一个入口，先保垂直切片 |
| Q3 | 云端 embedding 默认开还是关？ | **默认关闭**，用本地 bge-m3；提供一键切换与预估 | 首次索引慢，但无出站 |
| Q4 | v0.1 / M1 的知识库范围？ | **M0-A 只做项目集合，M1 加个人/主题集合** | 不把知识库做成大盘子 |
| Q5 | 实体/链接图谱是否进 v1？ | **不进**，M2 再做 | 检索质量靠 chunk 与元数据先撑住 |
| Q6 | 软删除保留多久？ | **默认 30 天**，可配置；物理清除二次确认 | 存储成本 vs 误删恢复 |
| Q7 | 是否允许插件直接读知识库？ | **不允许**，只能走 `search_knowledge` | 插件能力受限，但权限边界清楚 |
| Q8 | 是否提供跨项目全局搜索入口？ | **M1 提供**；结果标注集合，默认不混排个人资料 | 入口多一个，规则要清楚 |

---

## 13. 一句话

**知识库的价值不在「能搜」，而在「搜到的那一段，能证明你说的那句话」。**

StartNight 的知识库要同时满足四件事：

1. **私有资料是一等公民**：个人、项目、离线资料都能入库；
2. **证据可核对**：每条结论回到原文片段，找不到就说找不到；
3. **边界可控**：默认本地、最小范围、分级出站；
4. **数据可带走**：清单 + 文本 + 可选源文件，换机可重建。

这四件事，才是 WorkBuddy / Hermes / NotebookLM 都没同时做好的地方。
