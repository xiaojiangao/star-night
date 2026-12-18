# StartNight 办公文件与浏览器工具层设计规范（v1）

> **状态**：待审阅（先定契约，再落代码）
> **核心原则**：底层解析、写回、浏览器内核 **100% 复用成熟开源库**；自研部分只写薄薄一层 **统一 Tool 封装**，让 **经验 Runtime**、**ToolGateway 安全门禁**、**写前快照/一键撤销** 和 **万能画布实时刷新** 共享同一套原子契约。

---

## 1. 为什么包一层薄 Tool（而不是让 Agent 裸调开源库）

1. **直接服务经验引擎**：经验系统抽象绑定的是稳定的语义能力（如 `table.write_cells`、`doc.replace_placeholders`、`browser.extract_page`），而不是零散的 `exceljs` / `playwright` 调用细节。
2. **统一安全边界与回滚**：所有写操作统一经过 `ToolGateway`（工作区路径限制、L3 机密外发与不可恢复硬删除硬确认）和 `save-backup-service.js` 写前快照，前台「一键撤销」和「查看改动 / 核验（可选）」无需为每种格式单独写一套。
3. **统一画布联动**：每个工具返回 `changedFiles` / `targetLocator`，万能画布可据此亮起活动呼吸点并在完成后自动刷新预览。

---

## 2. 开源依赖选型（Node 24 + Electron 45）

| 能力域 | 选用的开源库 | 职责边界 | 暂不引入的重依赖 |
| :--- | :--- | :--- | :--- |
| **Excel（.xlsx）** | `exceljs` | 读取/写入单元格、公式、行追加，尽量保留原样式与合并单元格 | 不手写 OOXML 解析器 |
| **Word（.docx）** | `mammoth`（读语义/预览）、`docx`（新建）、`docxtemplater` + `pizzip`（模板占位符替换） | 读章节、保排版局部替换、生成结构化新报告 | 暂不上 OnlyOffice / LibreOffice headless |
| **PDF（.pdf）** | `pdfjs-dist`（读页/定位）、`pdf-lib`（填表/合并） | 按页提取、表单填充、合并拆分 | — |
| **PPT（.pptx）** | `pptxgenjs`（生成）；继续复用仓库现有 `pptx.js`（预览） | 生成基础演示文稿 | — |
| **浏览器** | Electron 自带 `WebContentsView`（前台内嵌与手动接管）+ `playwright-core`（CDP 附着自动化） | 同一页面视图内支持 Agent 自动操作与用户随时登录接管，并复用 `src/core/environment/` 页面检查能力 | 不另起独立无头 Chromium 进程割裂登录态 |

---

## 3. 统一工具返回契约与权限分级

### 3.1 统一返回结构（`ToolResult<T>`）

```ts
export interface ToolResult<T = unknown> {
  ok: boolean;
  capability: string;          // 供经验引擎绑定的抽象能力名，如 "table.write_cells"
  data?: T;
  changedFiles?: Array<{
    path: string;              // 相对工作区路径
    summary: string;           // 单行改动摘要，如 "更新 Q4汇总!B2:D5（4 行）"
    locator?: string;          // 如 "Q4汇总!B2:D5" / "section:2" / "p3"
  }>;
  backupId?: string;           // 写前快照 ID，供一键撤销使用
  verifyHints?: string[];      // 可选核验提示（供按需核验弹窗展示）
  warnings?: string[];
  error?: {
    code: string;              // 如 "E_PATH_DENIED" | "E_FILE_LOCKED" | "E_CONFIRM_REQUIRED"
    message: string;
  };
}
```

### 3.2 权限分级与硬护栏

| 风险级别 | 工具类型 | `全自动` 模式 | `仅高风险` 模式 | `逐步审阅` 模式 |
| :--- | :--- | :--- | :--- | :--- |
| **L0 只读** | 读表、读文档、读网页、读 PDF | 直接执行 | 直接执行 | 直接执行 |
| **L1 可逆写入** | 写单元格/追加行、生成新文档/替换副本、填表（带 `backupId` 快照） | 直接执行 | 直接执行 | 弹窗确认后执行 |
| **L2 高风险外部/覆盖** | 覆盖无模板原件、浏览器提交表单/外发数据 | 默认执行（若含 L3 敏感数据则强制确认） | 强制确认 | 强制确认 |
| **L3 硬护栏** | **L3 机密外发、不可恢复硬删除** | **强制确认（不可跳过）** | **强制确认** | **强制确认** |

---

## 4. 第一阶段最小原子工具清单（12 个）

### 4.1 Excel 工具（`table.*`）

| 能力名 | 风险 | 输入核心字段 | 输出核心字段 |
| :--- | :--- | :--- | :--- |
| `table.read_range` | L0 | `file`, `sheet?`, `range?`, `maxRows?` | `sheets[]`, `headers[]`, `rows[][]`, `totalRows` |
| `table.write_cells` | L1 | `file`, `sheet`, `updates: [{ cell, value \| formula }]` | `updatedCount`, `changedFiles`, `backupId` |
| `table.upsert_rows` | L1 | `file`, `sheet`, `keyColumn`, `rows: object[]` | `inserted`, `updated`, `changedFiles`, `backupId` |

### 4.2 Word 工具（`doc.*`）

| 能力名 | 风险 | 输入核心字段 | 输出核心字段 |
| :--- | :--- | :--- | :--- |
| `doc.read_sections` | L0 | `file`, `maxChars?` | `title?`, `sections: [{ id, heading, text }]` |
| `doc.replace_placeholders` | L1 | `templateFile`, `outputFile`, `values: Record<string, unknown>` | `replacedKeys[]`, `missingKeys[]`, `changedFiles`, `backupId` |
| `doc.create_report` | L1 | `outputFile`, `title`, `blocks: Block[]`（标题/段落/表格/列表） | `changedFiles`, `backupId` |

### 4.3 PDF 工具（`pdf.*`）

| 能力名 | 风险 | 输入核心字段 | 输出核心字段 |
| :--- | :--- | :--- | :--- |
| `pdf.read_pages` | L0 | `file`, `pages?: number[]`, `maxCharsPerPage?` | `pageCount`, `pages: [{ page, text }]` |
| `pdf.fill_form` | L1 | `file`, `outputFile`, `fields: Record<string, string \| boolean>` | `filledFields[]`, `changedFiles`, `backupId` |

### 4.4 浏览器工具（`browser.*`）

| 能力名 | 风险 | 输入核心字段 | 输出核心字段 |
| :--- | :--- | :--- | :--- |
| `browser.open_url` | L0 | `url`, `tabId?`, `reuseSession?` | `tabId`, `finalUrl`, `title` |
| `browser.extract_page` | L0 | `tabId?`, `mode?: 'text' \| 'table' \| 'links'`, `selector?` | `url`, `title`, `text?`, `tables?`, `links?` |
| `browser.click` | L1/L2 | `tabId?`, `selector \| text`, `expectNavigation?` | `url`, `clicked`, `requiresUserTakeover?` |
| `browser.fill_and_submit` | L2 | `tabId?`, `fields: [{ selector, value }]`, `submitSelector?` | `url`, `submitted`, `requiresUserTakeover?` |

> **手动接管规则**：当 `browser.*` 遇到登录页、验证码或二步验证时，立即返回 `requiresUserTakeover: true`，并在内嵌 `WebContentsView` 标签上提示用户手动接管，完成登录后再继续当前步骤。

---

## 5. 与现有 `m0a-runtime` 及经验系统的对接

- **不破坏已有解析模块**：现有 `xlsx.js` / `docx.js` / `pptx.js` / `legacy-doc.js` 继续负责索引与预览；新增工具适配器先放在独立目录 `src/core/tools/` 下（由 `ToolGateway` 统一注册与鉴权）。
- **经验能力名对齐**：所有工具的 `capability` 字段直接采用 `domain.action`（如 `table.write_cells`），便于经验 Runtime 做**跨文件、跨任务的抽象方法绑定**而不耦合底层库 API。
- **可恢复写入**：所有 L1/L2 文件写操作强制先调 `save-backup-service.js` 生成 `backupId`，并把 `changedFiles` 写入工具观测记录，前台动作条即可零成本获得「查看改动 / 核验（可选）」和「一键撤销」。
- **默认原子落盘**：写入 `.xlsx` / `.docx` / `.pdf` 时统一先写同目录临时文件再原子重命名，避免异常中断损坏用户原文件。

---

## 6. 建议分批实现顺序

1. **Batch 1（契约与注册骨架）**：落盘 `src/core/tools/contract.js`（统一 `ToolResult`、错误码、权限分级）和 `src/core/tools/registry.js`（注册 + `backupId` 钩子 + 原子写入工具）。
2. **Batch 2（办公文件读/写）**：先接通 `table.*`（`exceljs`）与 `doc.*`（`mammoth` / `docx` / `docxtemplater`），配套最小单元回归测试。
3. **Batch 3（PDF 工具）**：接通 `pdf.*`（`pdfjs-dist` / `pdf-lib`）。
4. **Batch 4（浏览器内嵌 + CDP 附着）**：在 `desktop/` 新增 `WebContentsView` 托管标签，再用 `playwright-core` 实现 `browser.*`，并复用 `src/core/environment/` 检查脚本。

---

## 7. 待你确认的 2 个小问题（确认后直接写 Batch 1）

1. **依赖包安装策略**：第一阶段是否允许直接往 `package.json` 加 `exceljs`、`docx`、`docxtemplater`、`pizzip`、`pdf-lib` 这几个轻量纯 JS 依赖（暂不加 `playwright-core` 到主进程，等 Batch 4 再加）？
2. **文件写入默认行为**：当目标文件未指定新输出路径时，默认**直接原地备份后更新原文件**（更符合「面向结果少弹窗」），还是默认**另存为 `xxx_已更新.xlsx` 副本**？
