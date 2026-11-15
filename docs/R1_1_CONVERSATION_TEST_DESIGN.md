# R1.1 连续对话测试设计

> 日期：2026-11-15  
> 目标：验证 StartNight 在同一个 session 内能接住“上一次的候选/搜索结果/打开记录”，同时不跨会话、不跨新话题错误复用。  
> 范围：Mock/真实文件夹具 + 真实 DeepSeek 子集；不改 RAG。

## 1. 状态模型

Runtime 短期状态全部按 `projectId + sessionId` 隔离：

| 状态 | 存储 | 生命周期 | 用途 |
|---|---|---|---|
| `PendingDisambiguation` | 内存 | 10 分钟 / 取消 / 新话题 | 同名文件候选、序号/路径选择 |
| `lastSearch` | 内存 | 10 分钟 / 新搜索覆盖 / 新话题清除 | `设计文档在哪` 后的 `打开` |
| `lastOpen` | 内存 | 10 分钟 TTL，记录最近 10 次 | `我上次打开是哪个` |
| `sessionId` | UI/API 请求 | 当前会话 | 隔离不同窗口/新会话 |

不写数据库；服务重启丢失，符合 working memory 定位。

## 2. 测试夹具

### F-A 多同名文件

```text
dir1/t.md
dir2/t.md
...
dir6/t.md
```

用于：歧义、序号、连续序号、路径后缀、取消、超出范围、长度排序。

### F-B 字面动作名

```text
t.md
打开t.md
```

用于：动作目标优先、字面文件名、`打开 打开t.md`、`打开第一个/第二个`。

### F-C 文件搜索

```text
docs/design.md
docs/other.md
docs2/design.md（多命中时）
test.docx（不支持解析）
```

用于：`设计文档在哪` → `打开`、多命中消歧。

### F-D 删除/Scope 变化

在 pending 产生后删除候选文件或写入 `.startnight/scope.json` 排除目录。

## 3. 用例矩阵

| ID | 对话序列 | 预期 |
|---|---|---|
| CT-01 | `t.md写了什么` | `AMBIGUOUS`，候选按路径长度升序 |
| CT-02 | CT-01 → `第一个` | DirectRead 候选 1，`targetBinding=valid` |
| CT-03 | CT-02 → `那第二个呢` | DirectRead 候选 2，保留候选上下文 |
| CT-04 | CT-03 → `第三个呢` | DirectRead 候选 3 |
| CT-05 | CT-01 → `第七个` | 超出范围，保留 pending，不读取 |
| CT-06 | CT-01 → `取消` | `CANCELLED`；随后 `第一个` 不复用候选 |
| CT-07 | CT-01 → 无关新问题 → `第一个` | 旧 pending 已清除，不读取 |
| CT-08 | CT-01 → 删除候选 1 → `第一个` | 不按旧序号读取；重新消歧/不可用 |
| CT-09 | CT-01 → Scope 排除候选 1 → `第一个` | 不读取；OUT_OF_SCOPE/重新消歧 |
| CT-10 | Session A 歧义，Session B `第一个` | B 不继承 A |
| CT-11 | `打开t.md`（存在 t.md 与 打开t.md） | 动作目标优先，打开 t.md |
| CT-12 | CT-11 → `打开 打开t.md` | 明确打开字面文件 打开t.md |
| CT-13 | `设计文档在哪`（唯一命中） | file-search，返回 design.md |
| CT-14 | CT-13 → `打开` | 打开 design.md，action=open-file |
| CT-15 | `设计文档在哪`（多个命中）→ `打开` | AMBIGUOUS，列候选 |
| CT-16 | CT-15 → `第一个` | 打开第一个搜索结果 |
| CT-17 | CT-13 → 无关新问题 → `打开` | 不打开旧搜索结果 |
| CT-18 | `打开 a.md` → `我上次打开是哪个` | 返回 a.md |
| CT-19 | UI `POST /api/session/open` → `我上次打开是哪个` | 返回 UI 打开的文件 |
| CT-20 | `打开我上次未完成的` | partial，不猜测；“未完成”未建模 |
| CT-21 | Session B `我上次打开是哪个` | 不继承 A 的 lastOpen |
| CT-22 | pending TTL 到期（注入 clock） | getContext 返回 null，需重新消歧 |
| CT-23 | CT-14/CT-16 的 Trace | 包含 conversational_reference / route / tool / DirectRead |

## 4. 通过标准

- 所有状态只影响当前 `sessionId`。
- 任何多候选都不得任意选择。
- 任何旧候选/旧搜索在删除、Scope 变化、新话题后不得继续使用。
- 每次 DirectRead 前重新校验文件存在与 Scope。
- Trace 可看到 router / tool / 消歧解析。
- 至少一个连续序列用真实 DeepSeek 跑通；Mock 不能替代真实文件读取证据。

## 5. 真实 DeepSeek 执行记录

夹具：`R1_EVIDENCE_20261115/ROUTER-002/fixture-conversation`  
Session：`conversation-real`

```text
t.md写了什么 → AMBIGUOUS（dir1/dir2/dir3）
第一个       → dir1/t.md
那第二个呢   → dir2/t.md
设计文档在哪 → file-search → docs/design.md
打开         → open docs/design.md
我上次打开是哪个 → docs/design.md
```

另一 session 输入 `第一个` 未继承候选（返回索引 pending，而不是打开文件）。

日志：

- `real-conv-ambiguous.json`
- `real-conv-first.json`
- `real-conv-second.json`
- `real-conv-design.json`
- `real-conv-open-design.json`
- `real-conv-last-open.json`
- `real-conv-other-session.json`

自动化：`tests/conversation-flow.test.mjs`；连续对话阶段 218/218，含后续更新测试当前全量 **221/221** 通过。

## 6. 非目标

- 不测试跨进程持久化 pending（明确不持久化）。
- 不测试跨设备会话同步。
- 不把“未完成”语义自动化猜测；需要后续接入 Run/Job。
- 不测试 DOC/DOCX 内容解析（只测试 UNSUPPORTED_FORMAT）。
