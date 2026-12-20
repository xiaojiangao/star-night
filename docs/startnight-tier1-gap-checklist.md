# StartNight 一流化差距补齐 Checklist（执行跟踪表）

> **目标**：把 StartNight 从「已具备外壳 + 工具层」推进到「体感对齐一线（Manus / Cursor / Claude Cowork）」的结果型个人 Agent 工作台。
> **当前进度**：**10 / 16 项代码与骨架已落地（`feat/shell-v1`）**，剩余 6 项均需在你本地环境联调真实依赖 / 账号 / 桌面构建完成。

---

## 阶段一：视觉闭环（让 Agent “看见”结果）
- [x] **1.1** 办公文件转 PDF 视觉复核适配器（`src/core/tools/visual-verify-adapter.js`：`verify.detect_libreoffice` / `verify.render_to_pdf`）
- [x] **1.2** PDF 逐页渲染截图适配器（`src/core/tools/pdf-screenshot-helper.js`：`verify.pdf_to_images` 调用 `pdftoppm`）
- [x] **1.3** 内嵌浏览器 `WebContentsView` 补齐 `captureScreenshot()` + 坐标点击 `clickAt()`，并暴露 `browser.screenshot` / `browser.click_at`

## 阶段二：Excel 公式重算与非结构化输入（OCR）
- [x] **2.1** Excel 公式重算与错误扫描适配器（`src/core/tools/formula-recalc-adapter.js`：`table.recalculate_check`）
- [x] **2.2** 扫描件 PDF / 图片表格 OCR 抽取适配器（`src/core/tools/ocr-adapter.js`：`pdf.ocr_pages` / `image.extract_table`，支持注入多模态视觉函数与 `tesseract.js` 兜底）
- [ ] **2.3** *(本地实测)* 用真实带公式 / 合并单元格 / 页眉页脚的 `.xlsx` 与 `.docx` 模板跑一轮保真回归

## 阶段三：运行时真接线与执行中途可纠偏（Steering）
- [ ] **3.1** *(需与 PR #33 合流)* 将 `createOfficeBrowserToolRegistry()` 通过 `gateway-bridge.js` 正式挂入 `AgentRuntime` / `ToolGateway`
- [x] **3.2** 补齐工具失败自动重试 / 退避策略（`src/core/tools/steering-runner.js`：`runWithRetry`）
- [x] **3.3** 支持执行中途用户在底部胶囊输入框插话纠偏（`SteeringController`：`steer / consumePending / pause / resume / abort`）
- [x] **3.4** 端到端办公黄金链路编排器（`src/core/tools/golden-office-pipeline.js`：`runOfficeGoldenPipeline` 串起提取 → Excel 模板克隆 → 公式体检 → Word 保真填充 → PDF 渲染复核，统一返回 `backupIds`）

## 阶段四：外部生态连接（MCP 客户端统一接入）
- [x] **4.1** MCP 外部工具统一接入适配器（`src/core/tools/mcp-client-adapter.js`：`normalizeMcpTool` / `registerMcpTools`）
- [x] **4.2** MCP 服务配置持久化与校验存储（`src/core/tools/mcp-config-store.js`：`loadMcpConfigs` / `saveMcpConfigs` / `validateMcpConfig`，供 `DockingDialog` 直接读写）
- [ ] **4.3** *(本地账号实测)* 验证 2 个高频外部连接器（如 GitHub、邮件/日历或网盘）

## 阶段五：桌面端零配置开箱即用
- [ ] **5.1** *(本地构建)* 将 `renderer-shell-v1.zip` 中的 `renderer/src/App.tsx` 覆盖到本分支并执行 `node scripts/shell-v1-check.mjs && npm run build`
- [ ] **5.2** *(本地安装)* 在 `package.json` 收口常用纯 JS 依赖（`exceljs / pizzip / docxtemplater / mammoth / docx / pdf-lib / pdfjs-dist`）
- [ ] **5.3** *(桌面发布)* Electron 桌面端签名、自动更新与异常崩溃一键恢复验收
