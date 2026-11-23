# 交接：旧版 DOC 支持与未索引文件可见（2026-11-23）

## 状态

- 分支：`m0a-runtime`，本次提交已推送到 `origin/m0a-runtime`。
- 工作区：提交后应为 clean；`release/` 为本地构建产物，已 gitignore。
- 产品阶段：稳定性 / 真实使用反馈阶段，暂不启动 Slice 4。

## 本次交付

1. **旧版 Word `.doc`（OLE）支持**
   - 使用 `word-extractor@1.0.4`（MIT，纯 JS，无 Office/外部 exe 依赖）。
   - 索引为文本片段（行号 locator），可直接文件问答，预览显示提取文本并标注“仅提取纯文本”。
   - 支持预览划词「问 AI / 解释 / 翻译 / 总结」；引用 freshness 按提取文本校验（含 docx/pptx 表格单元格）。
   - 源文件上限 200 MB；损坏/加密文件明确报错。
2. **未支持/超限文件可见**
   - 索引器写入 `skipped` 行和原因，项目树显示「未索引」徽标。
   - `/api/file` 对不支持格式返回 415，不按文本读取。
   - 文件监听会为不支持格式的新增/删除触发索引，未索引行增量更新；`~$` Word 锁文件自动忽略。
3. **稳定性**
   - 修复旧版 DOC 选中内容被误判 409、Office 引用 JSON 校验、docx/pptx 表格选择、监听忽略不支持格式。
   - 工作台 UI 的生成中等待改为确定性请求完成等待，消除测试时序抖动。

## 验证证据

- 全量测试：**808/808**；`npm run arch:lint` 通过。
- 新增测试：`tests/legacy-doc.test.mjs`、`tests/legacy-doc-ui.test.mjs`、`tests/quote-freshness.test.mjs`；更新 watcher/file-discovery/file-intent/binary/core/contracts/workbench 相关测试。
- 真实项目 `C:\workspaces\722mlt` 重新索引结果：
  - 348 个文件，336 ready，12 skipped，0 errors。
  - 三个旧版 `.DOC` 均 ready：技术手册 102 chunks、接口说明 4 chunks、系统技术要求 2 chunks。
  - 98 MB 手册直接预览成功（149,645 字符）；mock Provider 基于引用提问返回 200，引用定位到 `V7.DOC:7093-7122`。
- 打包：`release/StartNight-0.1.0-portable.exe` / `-setup.exe` 已重建，`word-extractor` 已包含在 `release/win-unpacked/resources/app/node_modules`；解包版可解析测试 DOC。
- 本轮未发起真实 Provider 网络请求（问答验证使用 mock）。

## 如何运行

```bash
npm test
npm start          # http://127.0.0.1:4173
npm run desktop    # Electron 开发窗口
npm run dist       # 生成便携版 + 安装包到 release/
```

本次交接时 Web 服务与解包版 exe 已启动；如重启机器，按上面的命令重新启动即可。

## 已知边界

- `.doc` 仅提取纯文本：版式、图片、分页、批注、修订不还原；引用只有行号，没有页码。
- `.docm`、`.xls`、`.pptm`、`.rtf` 等仍不支持；现在会以「未索引」状态显示，但不可读取。
- 大文档解析在索引 Worker / 预览请求中占用相应内存；超过 200 MB 会标记为未索引。
- `word-extractor` 是较老的 OLE 解析器，本地文件解析可接受，但需要保持错误隔离。
- 项目树现在会显示图片、`.properties`、`.jks` 等未索引文件；如认为噪音过大，可单独讨论目录级过滤，不要重新隐藏。

## 下一步

- 继续收集真实使用反馈，不主动制造新切片。
- 观察点：大文档索引耗时/内存、页级引用需求、`.doc` 表格内容检索质量、未索引文件在文件树中的噪音、真实 Provider 下的文档问答。
- 任何修复仍按“确认产品缺陷 → 最小复现 → 只修确认问题 → 测试/复审 → 报告后提交”的流程。
