# StarNight Desktop IPC 接线与发版验收指南（草案）

> 本文档对应 `docs/startnight-tier1-gap-checklist.md` 中的 **3.1（主干/Electron 接线）** 与 **5.3（桌面发版验收）**。所有新增文件均为独立脚手架，未改动现有 `src/core/` 与 `src/web/`。

## 1. 新增文件清单

| 文件 | 作用 |
| --- | --- |
| `desktop/tools-ipc-bridge.js` | 注册 12 条 `starnight:*` IPC 通道，接入 `gateway-bridge`、`EmbeddedBrowserManager`、`SteeringController`、`mcp-config-store`；强制对 `fs.delete_file` 及 L3 机密外发弹窗确认 |
| `desktop/tools-preload-api.js` | 通过 `contextBridge` 暴露 `window.starNightTools`（保持 `nodeIntegration: false`） |
| `desktop/crash-recovery.js` | 监听主进程异常与 `render-process-gone`，带 512 KB 日志轮转和 60 秒最多 2 次自动重载节流 |
| `desktop/auto-updater.js` | 懒加载 `electron-updater`；默认不自动下载/安装，必须用户主动确认 |
| `desktop/electron-builder.release.yml` | 打包/签名/公证/自动更新配置模板（未填入真实证书与 URL） |

## 2. 接线步骤（等 PR #30 → #33 合流后执行）

1. **主进程 `main.js`（`app.whenReady()` 之后）**：
   - 调用 `installCrashRecovery({ app, userDataDir: app.getPath('userData'), onBeforeCrash })`
   - 初始化 `registry = createOfficeBrowserToolRegistry()` 与 `bridge = createToolsGatewayBridge({ registry })`
   - 初始化 `steeringController = new SteeringController()`
   - 调用 `registerToolsIpc({ ipcMain, bridge, browserManager, steeringController, mcpConfigPath, mcpStore, confirmHighRisk })`
   - 调用 `registerAutoUpdaterIpc({ ipcMain, getMainWindow })`
2. **预加载脚本 `preload.js`**：
   - 调用 `exposeStarNightToolsApi(contextBridge, ipcRenderer)`
3. **高风险二次确认（硬护栏）**：
   - 即使前端处于 `全自动` 模式，`fs.delete_file` 和 `confidentialEgress: true` / `riskLevel: 'L3'` 也必须走 `confirmHighRisk` 弹窗，返回 `true` 才放行。

## 3. 5.3 桌面发版验收清单

- [ ] 安装 `electron-updater`（如需自动更新）并配置 `STARNIGHT_AUTO_UPDATE_URL` 或 GitHub Releases
- [ ] 配置 macOS `CSC_LINK` / notarization 或 Windows `WIN_CSC_LINK` 证书
- [ ] 验证 `crash-recovery.jsonl` 在模拟渲染进程崩溃后可正常写入，且连续崩溃超过 2 次/分钟不会死循环重载
- [ ] 验证 `window.starNightTools.invokeTool('fs.delete_file', ...)` 在 `auto` 模式下依然拦截并要求确认
- [ ] 验证 `window.starNightTools.browser.getTakeoverState()` 在登录/验证码页面可正确上报接管状态
