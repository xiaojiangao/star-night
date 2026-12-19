# StartNight 一流化差距补齐 Checklist（执行跟踪表）

> **目标**：把 StartNight 从「已具备外壳 + 工具层」推进到「体感对齐一线（Manus / Cursor / Claude Cowork）」的结果型个人 Agent 工作台。
> **状态图例**：`[x]` 已落地代码/文档（`feat/shell-v1`） · `[ ]` 待本地联调或下一批实现

---

## 阶段一：视觉闭环（让 Agent “看见”结果）
- [x] **1.1** 办公文件转 PDF 视觉复核适配器（`src/core/tools/visual-verify-adapter.js`：`verify.detect_libreoffice` / `verify.render_to_pdf`）
- [ ] **1.2** PDF 逐页渲染截图并接入多模态模型做排版自检（检查折行、溢出、串行、异常分页）
- [x] **1.3** 内嵌浏览器 `WebContentsView` 补齐 `captureScreenshot()` + 坐标点击 `clickAt()`，并暴露 `browser.screenshot` / `browser.click_at`

## 阶段二：Excel 公式重算与非结构化输入（OCR）
- [x] **2.1** Excel 公式重算与错误扫描适配器（`src/core/tools/formula-recalc-adapter.js`：`table.recalculate_check`，检测 `#REF! / #DIV/0! / #VALUE! / #NAME? / #N/A`，支持后续接 `hyperformula`）
- [ ] **2.2** 接入扫描件 PDF / 图片表格 OCR 抽取（`pdf.ocr_pages` / `image.extract_table`）
- [ ] **2.3** 用真实带公式/合并单元格/页眉页脚的 `.xlsx` 与 `.docx` 模板跑一轮保真回归

## 阶段三：运行时真接线与执行中途可纠偏（Steering）
- [ ] **3.1** 将 `createOfficeBrowserToolRegistry()` 正式挂载进 `AgentRuntime` / `ToolGateway`（通过 `gateway-bridge.js`）
- [x] **3.2** 补齐工具失败自动重试 / 退避策略（`src/core/tools/steering-runner.js`：`runWithRetry`，自动跳过硬护栏/路径/公式保护错误）
- [x] **3.3** 支持执行中途用户在底部胶囊输入框插话纠偏（`SteeringController`：`steer / consumePending / pause / resume / abort`）
- [ ] **3.4** 跑通第 1 条端到端办公黄金链路：`内嵌浏览器抓数据 → Excel 模板克隆填表 + 公式体检 → Word 模板替换 → 转 PDF 复核`

## 阶段四：外部生态连接（MCP 客户端统一接入）
- [x] **4.1** MCP 外部工具统一接入适配器骨架（`src/core/tools/mcp-client-adapter.js`：`normalizeMcpTool` / `registerMcpTools`，映射为 `mcp.<server>.<tool>` 并受 `ToolGateway` 风险分级约束）
- [ ] **4.2** 接通 `DockingDialog` 对接中心，支持用户配置远程 HTTP/SSE 或本地 stdio MCP 服务
- [ ] **4.3** 默认验证 2 个高频连接器（如 GitHub、日历/邮件或网盘）

## 阶段五：桌面端零配置开箱即用
- [ ] **5.1** 本地覆盖 `renderer/src/App.tsx` 并完成 `node scripts/shell-v1-check.mjs && npm run build`
- [ ] **5.2** 在 `package.json` 收口常用纯 JS 依赖（`exceljs / pizzip / docxtemplater / mammoth / docx / pdf-lib / pdfjs-dist`），确保普通用户无需手动 `npm install`
- [ ] **5.3** 完成 Electron 桌面端签名、自动更新与异常崩溃一键恢复验收
