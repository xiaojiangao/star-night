# ADR-002：多格式文档摄取与结构化证据

- 状态：Accepted（架构基线；v0.1 不实施）
- 日期：2026-11-15
- 范围：DOCX / XLSX / Java 等格式的解析、统一文档模型、证据定位
- 关联：ADR-001、`src/core/indexer.js`、`src/core/xlsx.js`、`src/core/tool-gateway.js`

## 1. 决策

多格式支持是独立能力线，**不与 Project Memory 混为一个开发任务**。

建议拆分：

```text
R1.2-A  Project Memory 跨 Session 只读恢复
R1.2-B  Multi-format Ingestion（独立子里程碑）
```

两者可以在同一版本窗口并行，但必须分别设计、分别测试、分别验收，不能用一个“R1.2 完成”笼统判定。

v0.1 当前处于功能冻结和发布门禁修复阶段；多格式解析属于冻结范围外的新能力，不进入当前 v0.1 发布承诺，避免继续扩大发布面。

| 版本 | 范围 | 验收 |
|---|---|---|
| v0.1 | 冻结现有功能、安全、真实环境、安装发布 | 现有发布门禁，不含 DOCX/XLSX 新解析 |
| R1.2-A | Project Memory 只读、跨 Session、Context Manifest | 独立验收 |
| R1.2-B1 | DOCX/XLSX/Java 基础解析、NormalizedDocument、Locator、stale/reparse | 独立验收，不阻塞 A |
| R1.5 | Excel 公式依赖、Java AST/调用关系、DOCX 复杂结构 | 新 ADR + 独立验收 |
| R2 | PPTX、OCR、图片理解 | 新 ADR |

## 2. 当前能力（事实）

| 格式 | 现状 |
|---|---|
| TXT / Markdown / JSON / XML | 已作为文本索引 |
| Java / JS / TS / Python 等代码 | 作为纯文本索引；**没有 AST** |
| PDF | 通过 `pdftotext` 提取文本，保留页码 |
| XLSX | 只有 `/api/file` 预览解析，**仅第一个 Sheet、无公式、无多 Sheet、不进索引** |
| DOCX / DOC | 文件发现可见，但 `UNSUPPORTED_FORMAT`，不索引 |
| PPTX / 图片 / OCR | 不支持 |

## 3. 统一文档模型

Parser 与 Retriever 解耦。每个 Parser 输出统一结构：

```ts
interface NormalizedDocument {
  fileId: string;
  path: string;
  format: 'markdown' | 'text' | 'docx' | 'xlsx' | 'pdf' | 'code';
  contentHash: string;
  parserVersion: string;       // 解析器升级后旧缓存可判定过期
  parserOptions: Record<string, unknown>;
  parsedAt: number;
  status: 'parsed' | 'partial' | 'failed' | 'unsupported';

  blocks: Array<Block>;
  metadata: Record<string, unknown>;
}

type Block =
  | { kind: 'heading'; level: number; text: string; locator: Locator }
  | { kind: 'paragraph'; text: string; locator: Locator }
  | { kind: 'table'; rows: string[][]; locator: Locator }
  | { kind: 'sheet'; name: string; locator: Locator }
  | { kind: 'cell'; sheet: string; ref: string; value: string; formula?: string; locator: Locator }
  | { kind: 'code-symbol'; symbolKind: 'class' | 'method' | 'function'; name: string; locator: Locator };

interface Locator {
  path: string;
  line?: number;
  page?: number;
  paragraph?: number;
  table?: number;
  row?: number;
  sheet?: string;
  cell?: string;
  slide?: number;
  symbol?: string;
}

interface CellEvidence {
  sheetName: string;
  coordinate: string;          // A1 / B12
  value?: string | number | boolean;
  formula?: string;
  cachedValue?: string | number | boolean; // 可能过期，不等于当前计算结果
  mergedRange?: string;
}
```

原则：

1. **原始文件是事实来源**，NormalizedDocument 与索引都是缓存。
2. 文件 hash 变化 → 重新解析；旧证据标记 stale，不继续作为当前证据。
3. 每个 Block 必须能定位回原文：
   - DOCX：标题/段落/表格序号（不承诺固定页码，Word 布局由客户端决定）；
   - XLSX：Sheet + 单元格/区域，公式单独保留；
   - Java：文件路径 + 行号 + 符号名（AST 阶段再增加类/方法关系）；
   - PDF：页码。
4. Parser 不修改 RAG/Retriever；解析结果进入现有 chunks/evidence 通道。
5. Memory 只能消费经过 Evidence 校验的事实，不能直接消费 Parser 私有对象。
6. 文档版本身份 = `contentHash + parserVersion + parserOptions`。原文件没变但 Parser 升级时，旧缓存必须可判定为需要重新解析，而不是继续冒充当前证据。
7. 增量解析失败时保留旧版本记录，但标记 `stale`/`failed`，不得把新旧解析结果混在同一个有效版本中。
8. 新解析必须完整成功后再原子切换索引版本；切换前不得删除旧版本，避免半写。

## 4. 分批能力

### R1.2-B1：基础摄取

- DOCX：段落、标题、表格文本；不执行宏。
- XLSX：多 Sheet、单元格值、公式文本、表头；不计算公式。
- Java：源码文本 + 轻量符号提取（package/import/class/method 签名/行号）。
- 统一 `NormalizedDocument`、Locator、stale/reparse。
- 更新文件发现：docx/xlsx 不再永远显示 NOT_INDEXED，而是按解析能力区分 `PARSED` / `UNSUPPORTED_FORMAT` / `FAILED`。

### P1：结构化增强

- Excel 公式依赖、合并单元格、区域/表格；仍不承诺公式求值，只展示公式与缓存值。
- Java AST（类/方法/调用关系）需单独评估运行时依赖与性能；当前零运行时依赖目标下不直接引入 tree-sitter 等二进制依赖。
- DOCX 样式/编号/跨表格关系。

### P2

- PPTX、图片 OCR、复杂扫描件；不在 R1.2 承诺。

## 5. 解析版本、原子切换与安全

### 版本追踪

每个文件解析版本至少记录：

```text
fileId
canonicalPath
contentHash
size
mtime
parserVersion
parserOptions
parsedAt
indexStatus: current | stale | failed | unsupported
```

规则：

- 原文件 hash 变化 → 旧版本 `stale`，新版本解析成功前不参与当前证据。
- Parser 升级 → 即使文件 hash 不变，也可标记需要重新解析。
- 增量解析失败 → 保留旧记录但标记 stale/failed，不混用。
- 新版本完整解析并通过校验后才原子替换索引；旧版本在新版本提交前保留。

### 安全解析

- 限制 ZIP 条目数、单条目解压大小、总解压大小、压缩比，防 zip bomb。
- 限制 XML 深度、节点数、单文本大小；禁用外部实体/实体扩展。
- 规范化 OOXML 内部路径，拒绝路径穿越；不访问外部链接。
- 不执行宏、不渲染 HTML/脚本、不调用外部 Office 程序。
- 解析失败必须释放临时文件，不留下半写索引。

## 6. 架构红线：Evidence 与 Memory 分离

```text
Parser → Evidence Store
Retriever → Evidence
Verifier → Evidence
Memory → 只能引用已经验证的 Evidence
```

Parser 不得直接写入 Project Memory 或 Global Memory。  
Word/Excel/Java/PDF/网页内容被系统读取，不会自动变成可信长期记忆；需要经过来源校验、Scope 分类、用户批准后才能提升。

## 7. 验收

每个格式必须有真实文件、真实 API/Trace、可回跳证据：

- DOCX：`PRD.docx` 中某段/表格内容可检索并定位到段落/表格。
- XLSX：`测试报告.xlsx` 多 Sheet、单元格坐标、公式文本可检索；不得伪造计算结果。
- Java：`UserService.java` 的类/方法可检索，引用包含文件路径与行号。
- 文件修改后重新解析；旧证据不得继续作为 CURRENT。
- 不支持格式返回 `UNSUPPORTED_FORMAT`，不陷入 RAG 猜测。
- 解析失败不删除原文件，不产生半写索引。

## 8. 风险

- 范围膨胀：Office 格式无穷尽，必须按格式列验收，不做“支持 Office”的模糊承诺。
- Excel 公式求值会引入计算语义和错误责任；ADR 明确只解析公式文本/缓存值。
- Java AST 与零运行时依赖冲突；先做词法/符号层，AST 另立 ADR。
- ZIP/OOXML 安全：zip bomb、路径穿越、超大 XML、宏/外部链接；解析器只读取数据，不执行宏/链接。
- 证据预算：表格/单元格可能产生大量 chunk，必须限制并保留结构定位。
- Memory 污染：解析出的内容仍按 Evidence/taint 处理，不能自动升级为 Project/Global Memory。
- 缓存值过期：Excel `cachedValue` 可能陈旧，回答必须标注“公式未重算”。
- Parser 升级：原文件不变但 Parser 变更，必须能识别旧缓存并重新解析。
- 原子切换：新旧解析版本不得混用；失败回滚不能删除旧版本。
- 附件安全：宏、外链、嵌入对象不执行；解析器不做 Office 进程自动化。

## 9. 结论

同意在 R1.2 规划多格式能力，但作为 **R1.2-B 独立工作包**，与 R1.2-A Project Memory 分开验收。  
当前 v0.1 不加入多格式解析；先完成发布门禁和 Project Memory 契约，再进入文档摄取。
