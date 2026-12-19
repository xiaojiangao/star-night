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
| **Excel（.xlsx）** | `exceljs` | 在原模板上克隆行样式、写入单元格/公式、保留合并单元格与打印设置 | 不手写 OOXML 解析器 |
| **Word（.docx）** | `mammoth`（只读语义/预览）、`docx`（无模板时新建）、`docxtemplater` + `pizzip`（模板保真填充） | **有模板绝不从 HTML 重建**，直接在模板 XML 骨架上替换与克隆 | 暂不上 OnlyOffice；二期可选 LibreOffice headless 做视觉复核 |
| **PDF（.pdf）** | `pdfjs-dist`（读页/定位）、`pdf-lib`（填表/合并） | 按页提取、表单填充、合并拆分 | — |
| **PPT（.pptx）** | `pptxgenjs`（生成）；继续复用仓库现有 `pptx.js`（预览） | 生成基础演示文稿 | — |
| **浏览器** | Electron 自带 `WebContentsView`（前台内嵌与手动接管）+ `playwright-core`（CDP 附着自动化） | 同一页面视图内支持 Agent 自动操作与用户随时登录接管，并复用 `src/core/environment/` 页面检查能力 | 不另起独立无头 Chromium 进程割裂登录态 |

---

## 3. 模板保真与格式零损坏规则（硬约束）

> **核心铁律**：只要用户提供了模板或现有文件，**严禁从零重建文档/表格**，必须遵循 **Preserve-by-Cloning（在原模板 XML / 工作簿骨架上原地克隆与填充）**。

### 3.1 Word（.docx）模板保真规则
1. **严禁 `mammoth` → HTML → `.docx` 往返转换**：该路径必丢页眉页脚、字体、间距、表格边框与分节符；`mammoth` **仅用于只读提取与预览**。
2. **模板填充优先走 `docxtemplater` + `pizzip`**：直接在模板原 `.docx` ZIP 的 XML 节点上替换变量与循环行，完整保留字体、字号、段落行距、首行缩进、页眉页脚、页边距、图片、目录与表格样式。
3. **跨 Run 占位符防护**：Word 经常把 `{{project_name}}` 拆成多个 `<w:r>` 节点；适配器需内置 XML 级占位符校验，并在 `verifyHints` 中报告未替换残留的 `{{...}}` 与 `missingKeys`。
4. **无占位符模板（样式参照）**：当用户只给了“参考排版文档”而没有 `{{}}` 标记时，先提取模板的样式表（标题层级、正文 `styleId`、字体/字号、表格边框与节属性），再按该样式表克隆生成，避免退回默认丑样式。

### 3.2 Excel（.xlsx）模板保真规则
1. **样本行样式深拷贝**：通过 `table.upsert_rows` 或追加数据行时，必须从模板指定的 **样本数据行（`templateRow`）** 逐列深拷贝 `style`（`font` / `fill` / `border` / `alignment` / `numFmt`）、行高与公式模式，禁止直接写无样式裸单元格。
2. **公式保护机制**：写入前自动检查目标单元格是否含有 `formula`；**默认拒绝静默覆盖公式单元格**（除非显式传入 `allowOverwriteFormula: true`），并在完成后检查公式数量未异常减少。
3. **布局结构保留**：强制保留原工作表的合并单元格、列宽、冻结窗格、筛选器、打印区域与页边距。
4. **高风险 XML 提前预警**：若检测到模板含 `.xlsm` 宏、数据透视表、复杂内嵌图表或高级条件格式，`verifyHints` 主动标记 `preserveRisk: 'high'`，提示用户先备份/另存副本或走桌面 Excel/LibreOffice 复核（避免已知纯 JS 库回写局限损坏图表/透视表）。

### 3.3 写后自动格式体检（输出前必跑）
每次模板写入完成后，工具自动执行一次轻量体检并写入 `verifyHints`：
- **Word**：残留 `{{...}}` 占位符检查、`missingKeys` 列表、页眉/页脚/分节数量与模板一致。
- **Excel**：公式单元格覆盖检查、合并单元格数量变化检查、关键数字格式 `numFmt`（千分位/百分比/日期）一致性检查。
- **二期可选视觉复核**：挂载 **LibreOffice headless** 将产物转 PDF / 逐页图，在核验弹窗中肉眼确认排版零错位。

---

## 4. 统一工具返回契约与权限分级

### 4.1 统一返回结构（`ToolResult<T>`）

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
  preserveRisk?: 'low' | 'medium' | 'high';
  verifyHints?: string[];      // 格式体检结果与可选核验提示
  warnings?: string[];
  error?: {
    code: string;              // 如 "E_PATH_DENIED" | "E_FORMULA_PROTECTED" | "E_CONFIRM_REQUIRED"
    message: string;
  };
}
```

### 4.2 权限分级与硬护栏

| 风险级别 | 工具类型 | `全自动` 模式 | `仅高风险` 模式 | `逐步审阅` 模式 |
| :--- | :--- | :--- | :--- | :--- |
| **L0 只读** | 读表、读文档、读网页、读 PDF | 直接执行 | 直接执行 | 直接执行 |
| **L1 可逆写入** | 写单元格/克隆行、模板替换/生成副本、填表（带 `backupId` 快照） | 直接执行 | 直接执行 | 弹窗确认后执行 |
| **L2 高风险外部/覆盖** | 覆盖无模板原件、强行覆盖公式、浏览器提交表单/外发数据 | 默认执行（若含 L3 敏感数据则强制确认） | 强制确认 | 强制确认 |
| **L3 硬护栏** | **L3 机密外发、不可恢复硬删除** | **强制确认（不可跳过）** | **强制确认** | **强制确认** |

---

## 5. 第一阶段最小原子工具清单（13 个）

### 5.1 Excel 工具（`table.*`）

| 能力名 | 风险 | 输入核心字段 | 输出核心字段 |
| :--- | :--- | :--- | :--- |
| `table.read_range` | L0 | `file`, `sheet?`, `range?`, `maxRows?` | `sheets[]`, `headers[]`, `rows[][]`, `totalRows`, `formulaCells[]` |
| `table.write_cells` | L1 | `file`, `sheet`, `updates: [{ cell, value \| formula }]`, `allowOverwriteFormula?` | `updatedCount`, `changedFiles`, `backupId`, `preserveRisk`, `verifyHints` |
| `table.upsert_rows` | L1 | `file`, `sheet`, `keyColumn`, `rows: object[]`, `templateRow?` | `inserted`, `updated`, `changedFiles`, `backupId`, `verifyHints` |

### 5.2 Word 工具（`doc.*`）

| 能力名 | 风险 | 输入核心字段 | 输出核心字段 |
| :--- | :--- | :--- | :--- |
| `doc.inspect_template` | L0 | `file` | `placeholders[]`, `styles[]`, `hasHeaderFooter`, `tables[]` |
| `doc.read_sections` | L0 | `file`, `maxChars?` | `title?`, `sections: [{ id, heading, text }]` |
| `doc.replace_placeholders` | L1 | `templateFile`, `outputFile`, `values: Record<string, unknown>` | `replacedKeys[]`, `missingKeys[]`, `leftoverTokens[]`, `changedFiles`, `backupId`, `verifyHints` |
| `doc.create_report` | L1 | `outputFile`, `title`, `blocks: Block[]`, `styleTemplateFile?` | `changedFiles`, `backupId`, `verifyHints` |

### 5.3 PDF 工具（`pdf.*`）

| 能力名 | 风险 | 输入核心字段 | 输出核心字段 |
| :--- | :--- | :--- | :--- |
| `pdf.read_pages` | L0 | `file`, `pages?: number[]`, `maxCharsPerPage?` | `pageCount`, `pages: [{ page, text }]` |
| `pdf.fill_form` | L1 | `file`, `outputFile`, `fields: Record<string, string \| boolean>` | `filledFields[]`, `changedFiles`, `backupId` |

### 5.4 浏览器工具（`browser.*`）

| 能力名 | 风险 | 输入核心字段 | 输出核心字段 |
| :--- | :--- | :--- | :--- |
| `browser.open_url` | L0 | `url`, `tabId?`, `reuseSession?` | `tabId`, `finalUrl`, `title` |
| `browser.extract_page` | L0 | `tabId?`, `mode?: 'text' \| 'table' \| 'links'`, `selector?` | `url`, `title`, `text?`, `tables?`, `links?` |
| `browser.click` | L1/L2 | `tabId?`, `selector \| text`, `expectNavigation?` | `url`, `clicked`, `requiresUserTakeover?` |
| `browser.fill_and_submit` | L2 | `tabId?`, `fields: [{ selector, value }]`, `submitSelector?` | `url`, `submitted`, `requiresUserTakeover?` |

> **手动接管规则**：当 `browser.*` 遇到登录页、验证码或二步验证时，立即返回 `requiresUserTakeover: true`，并在内嵌 `WebContentsView` 标签上提示用户手动接管，完成登录后再继续当前步骤。

---

## 6. 与现有 `m0a-runtime` 及经验系统的对接

- **不破坏已有解析模块**：现有 `xlsx.js` / `docx.js` / `pptx.js` / `legacy-doc.js` 继续负责索引与预览；新增工具适配器放在独立目录 `src/core/tools/` 下（由 `ToolGateway` 统一注册与鉴权）。
- **经验能力名对齐**：所有工具的 `capability` 字段直接采用 `domain.action`（如 `table.upsert_rows`、`doc.replace_placeholders`），便于经验 Runtime 做**跨文件、跨任务的抽象方法绑定**而不耦合底层库 API。
- **可恢复写入**：所有 L1/L2 文件写操作强制先调 `save-backup-service.js` 生成 `backupId`，先写同目录临时文件再原子重命名，避免异常中断损坏原模板。

---

## 7. 建议分批实现顺序

1. **Batch 1（契约与注册骨架）**：落盘 `src/core/tools/contract.js`（含 `ToolResult`、错误码、权限分级、`preserveRisk`、格式体检结构）和 `src/core/tools/registry.js`（注册 + `backupId` 钩子 + 原子写入工具）。
2. **Batch 2（模板保真办公文件读/写）**：先接通 `table.*`（`exceljs` + 样本行样式克隆 + 公式保护）与 `doc.*`（`doc.inspect_template` + `docxtemplater` + `pizzip` 保真替换），配套保真回归测试。
3. **Batch 3（PDF 工具）**：接通 `pdf.*`（`pdfjs-dist` / `pdf-lib`）。
4. **Batch 4（浏览器内嵌 + CDP 附着 + 可选视觉复核）**：在 `desktop/` 新增 `WebContentsView` 托管标签，再用 `playwright-core` 实现 `browser.*` 并复用 `src/core/environment/`；按需接入 LibreOffice headless 做 PDF/截图排版复核。

---

## 8. 待你确认的 2 个小问题（确认后直接写 Batch 1）

1. **依赖包安装策略**：第一阶段是否允许直接往 `package.json` 加 `exceljs`、`docx`、`docxtemplater`、`pizzip`、`pdf-lib` 这几个轻量纯 JS 依赖（暂不加 `playwright-core` 到主进程，等 Batch 4 再加）？
2. **文件写入默认行为**：当目标文件未指定新输出路径时，默认**先备份再原地更新原文件**（推荐，更贴合「面向结果少打扰」），还是默认**另存为 `xxx_已更新` 副本**？
