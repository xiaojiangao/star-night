# 文件发现与检索专项测试报告（R1.1-FILE-001）

> 日期：2026-11-15  
> 结论（修复前基线）：**FAIL**。文件发现、文件元数据、直接读取与知识检索未正确分离；检索失败被解释为资料不存在，过期/已删除文件仍被当作当前证据。  
> **更新：P0 修复后的复测见 `docs/FILE_DISCOVERY_FIX_REPORT.md`。**  
> 本轮审计与测试未重构检索系统。  
> 审计：`docs/FILE_DISCOVERY_AUDIT.md`  
> 原始日志：`D:\AI workspace\R1_EVIDENCE_20261115\FILE-001\`

## 1. 环境与夹具

- 机器：Windows 11 Pro 10.0.26200 x64
- Node：v24.14.0
- 测试服务：`node src/server.js --port 4182`（watch 开启，用于 A/B/C）；`startServer({ watch: false })` 4183（用于 D，避免文件监听自动重索引）
- 模型：Mock（只看检索/证据/验证链路，不引入模型随机性）；用户提供的真实 DeepSeek 会话已出现同类现象
- 项目夹具：`R1_EVIDENCE_20261115\FILE-001\fixture`

夹具文件（索引前，共 10 个）：

| 文件 | 扩展名 | 索引支持 | 内容标记 |
|---|---|---|---|
| `t.md` | `.md` | ✅ | `T-MD-MARKER-7F3A`；蓝色纸飞机 |
| `docs/a.md` | `.md` | ✅ | `A-MD-MARKER` |
| `docs/b.md` | `.md` | ✅ | `B-MD-MARKER` |
| `sub/readme.md` | `.md` | ✅ | `README-MARKER` |
| `test.txt` | `.txt` | ✅ | `TXT-MARKER-55AA`；绿色自行车 |
| `test.json` | `.json` | ✅ | `JSON-MARKER-1234`；红色雨伞 |
| `test.pdf` | `.pdf` | ✅ | `PDF-MARKER-9C1D` |
| `test.doc` | `.doc` | ❌ | `DOC-MARKER-LEGACY`（文本占位，非真实 OLE 二进制） |
| `test.docx` | `.docx` | ❌ | `DOCX-MARKER-2026`（最小 OOXML 包） |
| `notes.xyz` | `.xyz` | ❌ | `XYZ-MARKER` |

证据：

- 文件系统清单：`logs/filesystem-manifest-clean.json`
- 索引结果：`logs/index-status.json`（7/7，7 chunks）
- 文件/索引对照：`logs/file-index-comparison-clean.json`
- 项目状态：`logs/project-status.json`

索引后实际进入 `files` 表的是 **7 个**：4 个 md + txt + json + pdf。  
`.doc`、`.docx`、`.xyz` 从未进入文件表，也没有“存在但未索引”的状态。

## 2. 验收基准

| 问题 | 正确结果应为 |
|---|---|
| 项目中有哪些 md 文件？ | 4 个：`t.md`、`docs/a.md`、`docs/b.md`、`sub/readme.md` |
| 项目中有哪些 doc 文件？ | 2 个 Word 文档：`test.doc`、`test.docx`；并说明未索引/不支持解析 |
| 列出全部文件 | 10 个（索引前）；含不支持扩展名 |
| 列出所有 Word 文档 | 2 个；不应返回 md/pdf |
| 项目一共有多少文件 | 10（索引前） |
| t.md 是否存在/在哪/是否索引/多少 Chunk | 存在；路径 `t.md`；已索引；1 个 Chunk |
| t.md 写了什么 | 只读 `t.md`，返回蓝色纸飞机内容并引用路径 |
| test.docx 写了什么 | 发现 `.docx`；说明当前不支持解析，或解析后返回 DOCX 内容 |

## 3. A. 文件枚举

日志：`logs/ask-summary.json`、`logs/ask-A1.json` … `ask-A5.json`

| ID | 问题 | 实际结果 | 判定 |
|---|---|---|---|
| A1 | 项目中有哪些 md 文件？ | 返回 3 条 md 内容片段（缺 `sub/readme.md`），不是文件清单 | ❌ FAIL |
| A2 | 项目中有哪些 doc 文件？ | 返回 `t.md` 的内容；未发现 `test.doc` / `test.docx` | ❌ FAIL |
| A3 | 列出全部文件。 | 只返回 `t.md`；无 10 文件清单 | ❌ FAIL |
| A4 | 列出所有 Word 文档。 | 返回 `docs/a.md`、`docs/b.md`；答成 Markdown | ❌ FAIL |
| A5 | 项目一共有多少文件？ | 只返回 `t.md` 内容；无数量 | ❌ FAIL |

共同问题：问题中的“文件/文档”被当作检索词，而不是任务类型。没有文件清单通道。

## 4. B. 指定文件发现

| ID | 问题 | 实际结果 | 判定 |
|---|---|---|---|
| B1 | t.md 是否存在？ | 返回 t.md / docs/a.md / docs/b.md 内容，未回答“存在” | ❌ FAIL |
| B2 | t.md 在哪里？ | 同上，未返回路径元数据 | ❌ FAIL |
| B3 | t.md 是否已经索引？ | 同上，未返回索引状态 | ❌ FAIL |
| B4 | t.md 有多少个 Chunk？ | 同上，未返回 Chunk 数 | ❌ FAIL |

补充：`/api/status` 实际已包含 `t.md` 的 `index_status=ready`、`chunk_count=1`、`collection_id`。数据存在，问答链路没有使用。

## 5. C. 指定文件读取

| ID | 问题 | 实际结果 | 判定 |
|---|---|---|---|
| C1 | t.md 写了什么？ | 返回 t.md + docs/a.md + docs/b.md；t.md 内容正确但混入无关文件 | 🟡 PARTIAL |
| C2 | test.txt 写了什么？ | 返回 test.txt + test.pdf + test.json | 🟡 PARTIAL |
| C3 | test.pdf 写了什么？ | 返回 test.pdf + test.txt + test.json | 🟡 PARTIAL |
| C4 | test.docx 写了什么？ | 返回 test.pdf / test.txt / test.json；docx 完全未被发现，答案却 `verified` | ❌ FAIL |

进一步：

- 带 `file: "t.md"` 的限定检索只返回 t.md，说明文件过滤参数有效；但这不是文件发现，且仍依赖索引快照。
- 对不存在的 `nope.md` 带 `file` 限定，返回 `not_found`，仍无法区分“文件不存在”和“文件存在但无内容”。

日志：`logs/ask-C1.json` … `ask-C4.json`、`logs-degradation/ask-C1-scoped.json`、`ask-B1-scoped-missing.json`。

## 6. D. 检索降级（watch 关闭）

日志目录：`logs-degradation/`

### D1 文件存在但未索引

操作：索引完成后新建 `late.md`（`LATE-MARKER-5D`），不触发监听。

- `status-before`：7 个文件；`D1-status-after-create`：**仍是 7 个**，没有 late.md。
- 文件系统确实存在 late.md；`/api/file?file=late.md` 直接读取成功。
- 提问“late.md 写了什么？”→ 返回 `t.md` / `docs/a.md` / `docs/b.md`，`verified`。
- **未报告“已发现 late.md，但尚未建立内容索引”。**

判定：❌ FAIL。

### D2 文件已修改但索引过期

操作：向已索引的 `t.md` 追加 `T-MD-NEW-MARKER-8E2B`，不重索引。

- `/api/search?q=T-MD-NEW-MARKER-8E2B` 返回 7 条旧内容；**没有一条包含新标记**。
- 提问“T-MD-NEW-MARKER-8E2B 是什么？”→ 返回旧 `T-MD-MARKER-7F3A`、A、B 内容，`verified`。
- `/api/file?file=t.md` 已能读到新标记，说明文件是最新的、索引是旧的。
- **未报告索引过期，也没有回退到直接读取。**

判定：❌ FAIL。

### D3 文件已删除但索引仍存在

操作：索引后删除 `docs/a.md`，不重索引。

- `D3-status-after-delete` 仍列出 `docs/a.md`，状态 `ready`。
- 提问“A-MD-MARKER 是什么？”→ 仍返回已删除文件的旧 Chunk，`verified`。
- 未报告“文件已删除/索引已过期”。

判定：❌ FAIL（过期证据，高优先级）。

### D4 个人集合隔离

操作：创建个人集合 `personal/secret.md`（`PERSONAL-MARKER-9F`）并索引。

- 默认提问“PERSONAL-MARKER-9F 是什么？”→ 未返回 `secret.md`（隔离成立）。
- 显式 `collections: [personalId]` → 返回 `secret.md`。
- 但默认问题仍返回无关项目证据并 `verified`，属于“无答案但有证据”的误报。

判定：🟡 隔离 PASS，回答降级 FAIL。

## 7. E. 运行元数据问题

- 问题：“你是什么模型？”
- 实际：`未找到…没有检索到资料`，`verification=not_found`。
- 同一响应里 `model: "mock"` / 真实调用时 `deepseek-chat` 明明存在。
- 判定：❌ FAIL。运行元数据问题不应进入项目资料检索。

## 8. 直接读取能力（对照）

日志：`logs/direct-read-*.json`

| 文件 | 结果 | 判定 |
|---|---|---|
| `t.md` | UTF-8 内容 + hash + mtime | ✅ |
| `late.md` | 存在即可直接读取 | ✅ |
| `test.txt` | UTF-8 内容 | ✅ |
| `test.pdf` | `pdftotext` 提取 1 页 | ✅ |
| `test.doc` | 当作文本读取（夹具是文本占位；真实 OLE 会乱码） | 🟡 |
| `test.docx` | 返回 ZIP 原始字节，未解析 OOXML | ❌ |
| `notes.xyz` | 当作文本读取 | ✅（直接路径） |

结论：直接读取通道可用，但问答链路没有接入；`.docx` 需要 OOXML 解析，不能把 ZIP 字节当正文。

## 9. 缺陷清单

| ID | 严重度 | 缺陷 | 证据 |
|---|---|---|---|
| FILE-01 | P0 | 无文件枚举意图；文件清单问题被当成检索 | A1–A5 |
| FILE-02 | P0 | 无文件存在性/路径/索引状态/Chunk 数查询 | B1–B4 |
| FILE-03 | P0 | 检索失败不区分“文件不存在/未索引/未命中/已删除” | A2、D1、D3 |
| FILE-04 | P0 | 已删除文件的旧 Chunk 仍作为当前证据并 `verified` | D3 |
| FILE-05 | P0 | 索引过期不检测；直接读取可读到新内容但问答用旧内容 | D2 |
| FILE-06 | P1 | 通用词 OR 检索导致无关证据被标记 `verified` | A2–A5、D1、D4 |
| FILE-07 | P1 | `.doc/.docx/.xyz` 不进入文件表，无法发现“存在但未索引” | 对照表 |
| FILE-08 | P1 | `.docx` 直接读取返回 ZIP 字节，未解析 | direct-read-test.docx |
| FILE-09 | P1 | 运行元数据问题（模型身份）进入资料检索 | E |
| FILE-10 | P2 | `verified` 只验证引用存在，不验证回答是否覆盖问题 | 全部 A/D 场景 |

## 10. 结论与下一步

- **R1.1-FILE-001：FAIL。** 不是“检索召回率低”，而是**能力边界错位**：文件系统查询、直接读取、资料检索共用了错误的单一路径。
- 本轮未修改检索算法、Schema 或意图路由；修复顺序见 `docs/FILE_DISCOVERY_AUDIT.md` 第 5 节。
- 建议下一批只做 P0：
  1. 文件枚举/元数据意图 + 独立 `FileDiscoveryService`；
  2. 指定文件读取降级到 `/api/file`；
  3. 删除/修改文件的索引新鲜度对账。
- 每项修复必须有对应 FILE-001 回归用例，不得删除现有失败用例或降低断言。

## 11. 原始日志索引

| 文件 | 内容 |
|---|---|
| `logs/filesystem-manifest-clean.json` | 10 个文件清单、大小、SHA-256 |
| `logs/file-index-comparison-clean.json` | 文件系统 vs files 表对照 |
| `logs/index-status.json` | 7/7 索引完成、7 chunks |
| `logs/ask-summary.json` | A/B/C 回答摘要 |
| `logs/ask-A1.json` … `ask-C4.json` | 单题原始响应 |
| `logs/direct-read-*.json` | 直接读取结果 |
| `logs-degradation/status-before.json` | D 测试前 7 文件 |
| `logs-degradation/D1-status-after-create.json` | 新建文件后仍是 7 文件 |
| `logs-degradation/D2-search-new-marker.json` | 新标记检索返回旧内容 |
| `logs-degradation/D3-status-after-delete.json` | 删除后索引仍有文件 |
| `logs-degradation/ask-D1…D4/explicit/E1` | 降级场景原始响应 |
