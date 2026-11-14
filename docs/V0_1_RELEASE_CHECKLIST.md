# v0.1 发布清单（Release Checklist）

> 版本：v0.1.0  
> 状态：**功能冻结，产品化验证中**  
> 关联：`docs/V0_1_FREEZE.md`、`docs/ACCEPTANCE_TESTS.md`  
> 规则：本清单是发布依据；`npm test` 通过不是发布完成的充分条件。

## 0. 版本与范围确认

| 检查项 | 状态 | 验收标准 / 证据 |
|---|---|---|
| v0.1 功能边界冻结 | ✅ | `docs/V0_1_FREEZE.md` 已定稿 |
| 不新增 MCP / A2A / M6 | ✅ | 冻结文档变更规则 |
| 不预建空模块 / 空表 | ✅ | 代码审查；无 M6 实现 |
| 版本号 | ⬜ | `package.json` version 与安装包、CHANGELOG 一致 |
| 数据库 schema 版本 | ✅ | v30；`/api/health` 返回 `schemaVersion` |

## 1. 契约门禁（必须全部通过）

### 1.1 个人集合默认隔离

| 检查项 | 状态 | 验收标准 / 证据 |
|---|---|---|
| 文件树单独分组「个人集合」 | ✅ | React 文件树显示独立分组 |
| 文件明确标注「默认不参与检索」 | ✅ | 文件行 title / 路径标签 |
| 全局搜索默认排除个人集合 | ✅ | 默认 collection scope 只含项目 |
| 项目问答默认排除个人集合 | ✅ | `tests/personal-collection.test.mjs` |
| 状态计数分开统计 | ✅ | `/api/status` 的 `counts.files/chunks` 只算项目，`personalFiles/personalChunks` 单列 |
| 默认导出排除个人集合 | ✅ | `tests/m1-retrieval.test.mjs` KB-05 |
| 默认同步排除个人集合 | ✅ | 同上，`exportProjectSync.files` 断言 |
| 点击个人文件允许预览 | ✅ | `tests/personal-collection.test.mjs` |
| 打开个人文件不自动加入上下文 | ✅ | 默认检索范围未变；无自动 collection 注入 |
| v0.1 不开放跨集合检索入口 | ✅ | 聊天区只显示「项目集合」，无可勾选入口 |

### 1.2 云端与默认行为

| 检查项 | 状态 | 验收标准 / 证据 |
|---|---|---|
| 云端模型默认不自动选择 | ✅ | 无保存选择时优先 Ollama / Mock；云端需显式选择 |
| 云端 embedding 默认关闭 | ✅ | 默认 `hash`；仅显式 `STARTNIGHT_EMBEDDING` |
| Provider 密钥不进项目 / 导出 / 同步 / 日志 | ✅ | AES-256-GCM；API 只返回掩码 |
| 源文件默认不同步 | ✅ | 同步包只含元数据 / 引用 / 结果 |
| 默认导出只含项目集合 | ✅ | `listIndexedFiles(..., { collectionId: projectId })` |
| 局域网默认关闭 | ✅ | `/api/health` LAN=false；需 `npm run start:lan` |
| Docking 默认无连接 | ✅ | 需注册 → 验证 → 协商 → 授权 |
| 自进化默认只提案 | ✅ | 低风险自动仅显式 `autoDeploy`；中高风险必须批准 |

### 1.3 契约回归命令

```bash
npm test
npm run arch:lint
npm run test:personal-collection
npm run test:semantic
```

通过标准：

- [x] 全部通过
- [x] 178/178（本机测试，不代表真实环境验收）

## 2. 真实环境门禁（当前未通过）

> 必须在发布候选版本上执行，并记录环境、时间、结果。

| 检查项 | 状态 | 验收标准 / 证据 |
|---|---|---|
| 真实 Ollama 模型问答 | ⬜ | qwen 模型完成问答、引用、验证、Trace |
| 真实 DeepSeek / Anthropic / OpenAI 兼容问答 | ⬜ | 每个 Provider 至少 1 次真实成功 + 1 次失败注入 |
| 真实 1000+ 文件项目 | ⬜ | 用户真实目录；索引完成；引用可回跳；无重复 chunk |
| bge-m3 实际安装与检索 | ⬜ | 吞吐、首查延迟、召回质量有记录 |
| 1GB 产物分块传输 | ⬜ | 断点续传、hash 一致、无残留临时文件 |
| 断网 / 429 / 超时 | ⬜ | 明确降级或重试，不丢数据 |
| 磁盘满 / 强杀 / 数据库锁 | ⬜ | 可恢复或明确报错，不产生半写 |
| 故障后重启 | ⬜ | Run / Job / ToolCall 状态一致，可续跑或对账 |

已有证据只覆盖：

- [x] 合成 1000 文件规模测试
- [x] Mock / 注入 fetch 的 Provider 单元测试
- [x] 1MB 级分块传输测试
- [ ] 真实 1GB / 真实 bge-m3 / 真实模型矩阵

## 3. 数据安全门禁（当前未通过）

| 检查项 | 状态 | 验收标准 / 证据 |
|---|---|---|
| 全新 Windows 安装 | ⬜ | 干净机器安装并打开项目 |
| 覆盖升级 | ⬜ | 旧版本数据保留；schema 迁移成功 |
| 数据库备份 | ⬜ | 提供入口；备份文件可校验 |
| 数据库恢复 | ⬜ | 恢复到新目录；规则 / 记忆 / 会话 / 任务 / 引用完整 |
| 迁移失败回滚 | ⬜ | 失败不破坏原库；有可恢复备份 |
| 卸载清理 | ⬜ | 应用文件清理；用户数据按选择保留 |
| 同步包恢复 | ✅ | manifest / import 已有测试 |
| 审计链校验 | ✅ | 启动校验、篡改可发现 |

## 4. 发布工程门禁（当前未通过）

| 检查项 | 状态 | 验收标准 / 证据 |
|---|---|---|
| 便携版构建 | ✅ | `npm run dist` |
| 自签名开发证书 | ✅ | `scripts/sign-release.ps1`；本机 `Valid` |
| 自签名产物 | ✅ | portable + win-unpacked 已签名 |
| 本机签名验证 | ✅ | `Get-AuthenticodeSignature` → `Valid` |
| 公共受信签名 | ⬜ | 正式证书；其他机器无需手动信任 |
| 安装包（NSIS/MSI） | ⬜ | 安装 / 卸载 / 覆盖安装 |
| 自动更新 | ⬜ | stable / beta 通道；失败回滚 |
| 版本信息 | ⬜ | 应用、安装包、CHANGELOG 一致 |
| 变更记录 | ⬜ | `CHANGELOG.md` |
| 构建产物 hash | ⬜ | 记录 SHA-256 |
| 干净 Windows 安装验收 | ⬜ | 独立机器/虚拟机 |

签名命令：

```powershell
npm run dist
npm run sign:release:local   # 仅本机信任
Get-AuthenticodeSignature .\release\StartNight-0.1.0-portable.exe
Get-FileHash .\release\StartNight-0.1.0-portable.exe -Algorithm SHA256
```

> 自签名证书不是公共信任证书；其他机器需手动导入 `.startnight/certs/startnight-dev.cer`，不能作为公开发布签名。

## 5. 安全门禁

| 检查项 | 状态 | 验收标准 / 证据 |
|---|---|---|
| Provider Key 本地加密 | ✅ | AES-256-GCM + 独立主密钥 |
| OS 凭据库隔离 | ⬜ | 当前不是 DPAPI / safeStorage；发布前决定是否接入 |
| 密钥不进入日志 / Prompt / 审计参数 | ✅ | `tests/m3-security-verify.test.mjs` |
| LAN 令牌保护 | ✅ | 仅 `/api/sync/*`；Bearer |
| 同步包加密 | ✅ | AES-256-GCM |
| 交接签名 / 加密 | ✅ | ticket token HMAC + 可选口令加密 |
| 审计链 | ✅ | 启动校验、篡改可发现、可导出 |
| Kill switch | ✅ | 中止运行、撤销审批、取消索引 |
| Docking 出站与 scope | ✅ | L2 确认、L3 拒绝、外部 data/untrusted |
| 依赖审计 | ✅ | 运行时零依赖；仅开发依赖 |
| 构建产物不含密钥 / `.startnight` | ⬜ | 发布前检查 asar/解包目录 |

## 6. 文档与可访问性

| 检查项 | 状态 | 验收标准 / 证据 |
|---|---|---|
| README 与冻结文档一致 | ✅ | 顶部指向 `V0_1_FREEZE.md` |
| ACCEPTANCE 声明测试非独立验收 | ✅ | 顶部声明 |
| CHANGELOG | ⬜ | 版本变更、已知问题 |
| 用户安装 / 升级 / 备份说明 | ⬜ | 面向用户文档 |
| 可访问性人工审计 | ⬜ | 全键盘、对比度、屏幕阅读器 |
| 已知限制清单 | ✅ | 本清单第 8 节 |

## 7. Go / No-Go

发布候选必须同时满足：

- [ ] 契约门禁全部 ✅
- [ ] 真实环境门禁全部 ✅
- [ ] 数据安全门禁全部 ✅
- [ ] 发布工程门禁全部 ✅
- [ ] 无 P0 / P1 未解决缺陷
- [ ] 签名与安装包已验证
- [ ] 变更记录与已知问题已发布

签字：

| 角色 | 姓名 | 日期 | 结论 |
|---|---|---|---|
| 产品 | | | |
| 工程 | | | |
| 安全 | | | |
| QA | | | |

发布信息：

- 版本：
- Commit：
- 构建时间：
- 安装包 SHA-256：
- 签名指纹：
- 验收环境：

## 8. 已知限制（不阻塞 v0.1，但必须披露）

- M6 多人协作 / 通讯中枢未实装
- MCP / A2A 独立协议适配未实装；Docking 当前是通用 HTTP
- Provider 工具调用协议未统一
- 操作系统级划词未做；当前是剪贴板交接
- OCR、旧版 XLS、复杂 Office 未覆盖
- 自签名证书不是公共信任证书
- Provider Key 不是 OS 凭据库级隔离
- 真实 1GB / bge-m3 / 真实模型矩阵尚未留证
- 完整 WCAG 人工审计未做
