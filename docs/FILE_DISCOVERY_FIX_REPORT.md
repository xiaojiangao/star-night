# 文件发现与证据有效性 P0 修复报告（R1.1-FILE-001）

> 日期：2026-11-15  
> 范围：只做 P0 最小闭环，不重构原有 RAG、不新增 Agent、不改 Schema。  
> 前置：`docs/FILE_DISCOVERY_AUDIT.md`、`docs/FILE_RETRIEVAL_TEST_REPORT.md`  
> 复测证据：`D:\AI workspace\R1_EVIDENCE_20261115\FILE-001\logs-accept\`  
交叉核对：`logs-accept/filesystem-index-crosscheck.json`（真实文件系统 10 个 / 索引登记 7 个 / md 4 / Word 2）

## 0. 结论

P0-1～P0-4 的最小闭环已实现并通过自动化 + 真实文件系统复测：

- 文件枚举、存在性、路径、格式、索引状态由独立的 `FileDiscoveryService` 回答。
- 指定文件内容优先直接读取当前原文件，不再先做全库语义检索。
- 修改/删除/重命名后的旧 Chunk 不再作为有效证据；来源状态进入验证维度。
- `verified` 拆成来源有效性、引用完整性、回答支持度三个维度；真实引用但答非所问不再标记 `verified`。

自动化：`195/195` 通过（P0 阶段；当前含 ROUTER-002 共 `198/198`），`npm run arch:lint` 通过。  
真实复测：19 个场景全部符合预期（`logs-accept/acceptance-summary.json`）。

## 1. 新增与修改

| 文件 | 作用 |
|---|---|
| `src/core/file-discovery.js` | 文件系统清单 + 索引登记合并；CURRENT/MODIFIED/DELETED/NOT_INDEXED/INDEXING/FAILED/UNKNOWN |
| `src/core/intent-router.js` | 文件枚举、元数据、指定文件读取、运行元数据、开放问答的窄意图分流 |
| `src/core/runtime.js` | 意图分支、直接读取、过期证据过滤、确定性文件回答 |
| `src/core/verifier.js` | 三维验证：Source Validity / Citation Integrity / Answer Support |
| `src/core/agent-runtime.js` | 透传 `fileDiscovery` |
| `src/server.js` | `/api/ask`、`/api/ask/stream` 创建 Discovery；验证维度进入响应 |
| `src/cli.js` | CLI ask 同样启用 Discovery |
| `renderer/src/App.tsx`、`src/web/styles.css` | 回答状态旁显示“来源 / 引用 / 支持”三维状态 |
| `tests/file-discovery.test.mjs` | 清单、未索引格式、MODIFIED/DELETED/重命名 |
| `tests/intent-router.test.mjs` | 意图分流，开放问答不误伤 |
| `tests/file-intent-api.test.mjs` | 端到端枚举/元数据/直接读取/过期过滤 |
| `tests/evidence-verification.test.mjs` | 文件名、唯一标识、来源失效、正确 verified |

## 2. 行为变化

### 2.1 文件发现

`FileDiscoveryService` 以授权 Workspace 根为边界扫描真实文件：

- 不受 `files` 表扩展名限制：`.doc/.docx/.xyz` 也会出现，状态为 `NOT_INDEXED` 并说明原因。
- 文件枚举与指定文件直接读取**不要求索引完成**；空索引项目也能立即回答文件清单或读取原文。
- 索引登记只提供 `indexStatus`、`Chunk` 数、索引 hash。
- 索引 hash 与当前文件 hash 一致即 `CURRENT`，不再仅凭 mtime 误判；hash 不可用时才回退大小/mtime。
- 文件不存在但仍有索引记录 → `DELETED`。
- 修改后未重索引 → `MODIFIED`。
- 重命名 → 旧路径 `DELETED` + 新路径 `NOT_INDEXED`。

### 2.2 意图分流

只识别明确表达，不改变开放问答：

| 问题 | 路由 |
|---|---|
| 有哪些 md 文件 / 列出全部文件 / 一共有多少文件 / Word 文档 | `file-enumeration` → 文件清单 |
| t.md 是否存在/在哪/是否索引/多少 Chunk | `file-metadata` → 文件元数据 |
| t.md 写了什么 / test.docx 写了什么 | `file-content` → 当前文件直接读取 |
| 你是什么模型 | `runtime-metadata` → 运行时元数据 |
| 支付回调怎么验签 | `knowledge` → 原 FTS/向量检索 |

### 2.3 指定文件读取

- 文本/代码/Markdown/JSON/PDF：直接读取当前文件，生成当前来源证据，不再使用旧 Chunk。
- `.doc/.docx/.xls/.xlsx`：明确返回 `UNSUPPORTED_FORMAT`，不伪装成“未找到”。
- 文件不存在 / 已删除：分别返回明确状态。
- 已存在但未索引：仍然可以读取内容（P0-2）。

### 2.4 新鲜度与证据

- 普通检索命中后，对每个证据文件调用 Discovery：
  - `CURRENT` 才保留；
  - `MODIFIED/DELETED/NOT_INDEXED/INDEXING/FAILED/UNKNOWN` 从证据包排除，并记录在 `sourceValidity.invalid`。
- 若唯一标识（如 `A-MD-MARKER`）在剩余证据中不存在，直接返回“未找到支持该问题的有效证据”，不调用模型伪造答案。
- 过期来源不会进入 `verified`。

### 2.5 验证维度

响应新增：

```json
"dimensions": {
  "sourceValidity": { "status": "valid|invalid|unknown|not_applicable", "checked": [], "invalid": [] },
  "citationIntegrity": { "status": "valid|partial|invalid|empty|not_applicable", "supportedCount": 1, "total": 1 },
  "answerSupport": { "status": "supported|unsupported|unknown|not_applicable", "matchedTerms": [] }
}
```

规则：

- 引用逐字存在 → Citation Integrity 通过；
- 但 Source Validity 失效或 Answer Support 未通过时，整体不得 `verified`，最多 `partial`；
- 文件名/唯一标识是硬约束；普通问题按主题词重合度判定；
- 文件枚举/元数据/运行元数据使用确定性验证，不套用 Chunk 引用验证。

## 3. 复测结果（真实文件系统）

夹具：10 文件（4 md、txt、json、pdf、doc、docx、xyz）；索引 7 个；`.doc/.docx/.xyz` 未索引但可发现。  
证据：`logs-accept/`（19 个 JSON + summary）

| 场景 | 结果 | 状态 |
|---|---|---|
| md 枚举 | 4 个 Markdown，只含 md | ✅ verified |
| doc/Word 枚举 | `test.doc`、`test.docx`，标注 NOT_INDEXED/不支持 | ✅ verified |
| 全部文件 | 10 个，含未索引格式 | ✅ verified |
| 数量 | 10 个；未索引/不支持 3 个 | ✅ verified |
| t.md 元数据 | CURRENT、1 Chunk | ✅ verified |
| t.md 内容 | 直接读取当前文件；蓝色纸飞机 | ✅ verified |
| test.docx 内容 | UNSUPPORTED_FORMAT | ✅ partial |
| 模型身份 | 当前模型 mock | ✅ verified |
| 修改 t.md 后元数据 | MODIFIED | ✅ partial（不冒充 CURRENT） |
| 修改后直接读新内容 | 读取到新标记 | ✅ verified |
| 修改后旧标记 | 旧 Chunk 已排除，无支持证据 | ✅ not_found |
| 新建未索引 late.md | 直接读取成功 | ✅ verified |
| 删除 docs/a.md 后旧标记 | 旧 Chunk 排除，无支持证据 | ✅ not_found |
| 删除后指定文件读取 | 文件已删除 | ✅ not_found |
| 删除后 md 枚举 | 不含 docs/a.md | ✅ verified |
| 无关 FTS 命中 | 不标记 verified | ✅ not_found |
| 个人集合默认 | 不进入项目检索 | ✅ not_found |
| 个人集合显式 | 返回 secret.md | ✅ verified |

## 4. 回归与兼容

- 原有 `188` 个测试 + P0 新增 `7` 个 = **195/195** 通过；ROUTER-002 后为 **198/198**。
- 没有删除/降低既有断言。
- 没有修改数据库 Schema。
- 没有新增 Agent/Supervisor。
- 没有替换原有 FTS/向量检索；只在明确意图和证据校验处增加分支。

## 5. 已知限制

- `.doc/.docx` 当前只做到“发现 + 明确不支持”，没有 OOXML 解析；`.doc` 二进制同样不支持。
- 文件清单按需扫描并计算 hash；大型工作区首次枚举会比普通问答慢，但普通问答只对命中的少量证据做 hash 检查。
- `/api/status` 仍以索引登记为主，删除文件在重索引前可能仍出现在旧状态列表；问答与文件发现已使用真实文件系统。
- Answer Support 是确定性启发式（文件名、唯一标识、主题词重合），不是语义裁判；复杂同义表达仍可能标为 unknown/partial。
- 个人集合显式检索暂时跳过项目来源检查（集合根不同），保持原有隔离语义。

## 6. 下一步

- P1：DOCX/DOC 解析、`/api/status` 与真实文件系统合并、语义级 Answer Support 评估。
- 不在本轮引入新 Agent；先保证事实来源可靠。
