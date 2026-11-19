# M4.1 本地配置闭环验收记录

> 日期：2026-11-19
> 验收结论：**PASS**
> 范围：隔离环境 + 假 Key 的 Electron 本地配置完整生命周期
> 不包含：M4.2 真实 Key、M4.3 Provider 连通性

## 1. 验收前提

- 代码审查结论：`PASS_WITH_RESERVATIONS`（见 `docs/M4_PROVIDER_STORAGE_CODE_REVIEW_RECORD.md`）
- 验收使用真实 Electron 桌面入口、真实 React 设置页面、真实 Electron safeStorage
- 仅使用假 Key
- 不读取真实 `providers.json` / `provider.key`
- 不连接 DeepSeek / Ollama
- 证据只包含布尔值、脱敏 UI 和配置结构元数据

## 2. 隔离环境

```text
平台：Windows 11 10.0.26200
Electron：45.3.2
STARTNIGHT_HOME：临时目录
Electron userData：临时目录
LOCALAPPDATA：临时目录
项目目录：临时目录
临时目录位置：仓库外
```

启动应用前清除：

```text
ANTHROPIC_API_KEY
ANTHROPIC_BASE_URL
ANTHROPIC_AUTH_TOKEN
ANTHROPIC_MODEL
STARTNIGHT_ANTHROPIC_AUTH_TOKEN
STARTNIGHT_ANTHROPIC_MODEL
OPENAI_API_KEY
OPENAI_BASE_URL
STARTNIGHT_OPENAI_MODEL
DEEPSEEK_API_KEY
DEEPSEEK_BASE_URL
STARTNIGHT_DEEPSEEK_MODEL
STARTNIGHT_MODEL
OLLAMA_HOST
STARTNIGHT_PROVIDER_KEY
STARTNIGHT_REAL_HOME
```

Ollama 探测使用本地隔离 stub，仅响应 `GET /api/tags` 并返回空模型列表；本轮记录到的所有请求均为该端点。

## 3. 验收矩阵

| 项目 | 结果 | 证据 |
|---|---|---|
| 首次通过真实 UI 输入假 Key | PASS | 表单输入并保存 |
| safeStorage 加密落盘 | PASS | `apiKeyEnc.v = 2`，`backend = electron-safe-storage` |
| 配置文件无明文 Key | PASS | 结构检查和全文扫描均未发现假 Key |
| UI 掩码 | PASS | 显示 `••••0041`，DOM 无完整 Key |
| 重启后配置仍存在 | PASS | 同一 userData 重启后 profile 存在 |
| 重启后解密 | PASS | 独立 Electron inspector 使用真实 safeStorage 解密成功 |
| 凭据注入准备 | PASS | 捕获请求头符合 `Bearer ...`，仅调用捕获 fetch 一次 |
| 无真实网络请求 | PASS | inspector 将全局 fetch 替换为抛错函数 |
| 修改 Key | PASS | 掩码变为 `••••0042`，密文摘要变化 |
| 新密文生效 | PASS | inspector 解出新假 Key，旧假 Key 不匹配 |
| 删除 Provider | PASS | UI 行、profile、名称和 id 均被清理 |
| safeStorage 不可用 | PASS | 保存抛出 `SECRET_BACKEND_UNAVAILABLE`，未创建配置文件 |
| 日志/异常脱敏 | PASS | App 和 inspector 输出及整个临时目录未发现假 Key |
| Git 跟踪检查 | PASS | 未跟踪 `providers.json` / `provider.key`，`.gitignore` 生效 |
| 隔离目录检查 | PASS | 临时目录位于仓库外 |

## 4. 证据

证据目录位于仓库外：

```text
C:\p2-evidence\m4_1_local_config
```

文件哈希：

```text
3f3001baecf0adf54ab1561c833e212ddd5d9e396ffc2acfa87cdbd013ece2a1  01-first-save.png
69de0a33d35a0f5bf51abf966ae76915f2c931ebc7ead919e25cf1035bd842f9  02-restart.png
cbd9549e00b7c594e9b5da028d7863289c09fc09c01a03629e55223a1698c58f  03-modify.png
a8b0dea34e37a08e16bed6402d5c168f3307927830525ff089b95d32770dd991  04-delete.png
d188bcd5c0b7571ff0e93df11799581e3e67d5c0d8df50470415530060c86e94  M4_1_RESULT.json
```

证据不进入 Git。

## 5. 本阶段发现并修复的启动阻断问题

真实 Electron 启动时发现：

```text
ReferenceError: randomUUID is not defined
desktop/main.js
```

修复：显式导入 `randomUUID`。

```js
import { randomUUID } from 'node:crypto';
```

同时将 `createSafeStorageBackend()` 提取到：

```text
desktop/safe-storage-backend.js
```

`desktop/main.js` 从该模块导入，行为不变；验收脚本复用同一个生产后端实现。

## 6. 测试结果

```text
M4.1 隔离 Electron 验收            PASS
tests/desktop.test.mjs             4/4 PASS
tests/m4-provider-config.test.mjs  18/18 PASS
完整测试套件                       636/636 PASS
arch:lint                          PASS
```

复现命令：

```bash
node scripts/m4-local-config-acceptance.mjs
```

## 7. 未覆盖项与限制

- 未使用真实 Key。
- 未读取或迁移真实 `providers.json`。
- 未验证实际系统 DPAPI 故障；safeStorage 不可用是通过在隔离 Electron 进程中把 `isEncryptionAvailable()` 置为 `false` 模拟的。
- 未验证 DeepSeek / Ollama 真实连通性。
- 父目录 fsync、safeStorage 同步 API 弃用仍为已知技术债。
- M4.1 PASS 不代表 M4.2 或 M4.3 已通过。

## 8. 边界

```text
M4.1：PASS
M4.2 本机真实 Key 闭环：未授权、未执行
M4.3 Provider 连通性：未授权、未执行
```
