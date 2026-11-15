# v0.1 发布清单（Release Checklist）

> 版本：v0.1.0  
> 状态：**功能冻结，产品化验证中**  
> 范围说明：本清单对应 **当前只读 M0 产品化基线**，不包含 2026-11-15 新确认的文档编辑/版本闭环。新产品目标见 `docs/PRODUCT_VISION.md` 与 `docs/PRD.md`；新 v0.1 发布门禁需另立清单。  
> 关联：`docs/V0_1_FREEZE.md`、`docs/V0_1_R1_1_PLAN.md`、`docs/V0_1_BACKUP_DESIGN.md`、`docs/ACCEPTANCE_TESTS.md`  
> 规则：本清单是发布依据；`npm test` 通过不是发布完成的充分条件。  
> R1 结论：**BLOCKED**。R1.1 按 A（数据安全）→ B（发布工程）→ C（真实数据/模型）→ D（故障/内存）分批独立验收。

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
npm run test:backup
npm run test:update
npm run test:files
```

通过标准：

- [x] 全部通过
- [x] 273/273（本机测试，不代表真实环境验收）

## 2. 真实环境门禁（当前未通过）

> 必须在发布候选版本上执行，并记录环境、时间、结果。

| 检查项 | 状态 | 验收标准 / 证据 |
|---|---|---|
| 真实 Ollama 模型问答 | ✅ | qwen3:30b-a3b 完成问答、引用、验证、Trace（R1 证据） |
| 真实 DeepSeek 问答 | ✅ | 真实 key 成功；无效 key 401；引用核验通过（R1 证据） |
| Anthropic / OpenAI 兼容问答 | ⬜ BLOCKED | 无凭证；实验性接入，不属 v0.1 承诺强制验收；有凭证再补 |
| 真实 1000+ 文件项目 | ⬜ | 用户真实目录；索引完成；引用可回跳；无重复 chunk |
| bge-m3 实际安装与检索 | ⬜ | Ollama 无该模型；吞吐、首查延迟、召回质量待记录 |
| 1GB 产物分块传输 | ✅ | 断点续传、hash 一致；峰值 RSS 见 R1-08 风险 |
| 断网 / 429 / 超时 | ⬜ | 明确降级或重试，不丢数据 |
| 磁盘满 / 强杀 / 数据库锁 | 🟡 | 索引 SIGKILL 恢复通过；磁盘满与数据库锁未测 |
| 故障后重启 | 🟡 | 索引 Run/Job 恢复通过；其他状态待补 |

已有证据只覆盖：

- [x] 合成 1000 文件规模测试
- [x] Mock / 注入 fetch 的 Provider 单元测试
- [x] 1MB 级分块传输测试
- [x] 真实 Ollama / DeepSeek 成功与部分失败注入
- [x] 真实 1GiB 传输与中断续传
- [ ] 真实 1000+ 文件 / 真实 bge-m3 / Anthropic/OpenAI 凭证矩阵
- [ ] 断网、429、超时、磁盘满、数据库锁的完整故障矩阵

> R1-08：1GiB 传输峰值 RSS 随文件近似线性（256MB→337MB、512MB→601MB、1GB→1106MB，GC 后未明显释放）。已记录为风险，不在 R1.1-A 立即重构；R1.1-D 决定是否改流式读取/分批校验。

## 3. 数据安全门禁（当前未通过）

| 检查项 | 状态 | 验收标准 / 证据 |
|---|---|---|
| 全新 Windows 安装 | ⬜ | 干净机器安装并打开项目 |
| 覆盖升级 | 🟡 | 真实 NSIS 0.1.0（当前源码 baseline）→0.1.1 通过，数据保留；历史发布版→RC 未验证 |
| 数据库备份 | ✅ | UI / API / CLI 入口；`VACUUM INTO` 一致快照 + manifest + SHA-256；`tests/backup.test.mjs` |
| 数据库恢复 | ✅ | 恢复到新目录；规则 / 记忆 / 会话 / 任务 / 引用 / 索引完整；失败回滚；`tests/backup.test.mjs` |
| 迁移失败回滚 | ✅ | 迁移前快照；失败自动恢复；`tests/backup.test.mjs` 构造 v28→v29 失败 |
| 真实项目备份/恢复证据 | ✅ | 210 文件 / 2016 chunks / 31 MB 快照；创建、校验、新目录恢复、篡改拒绝、迁移回滚、恢复失败回滚；`R1_EVIDENCE_20261114/06_R1_1/A_backup/` |
| 卸载清理 | ⬜ | 应用文件清理；用户数据按选择保留 |
| 同步包恢复 | ✅ | manifest / import 已有测试 |
| 审计链校验 | ✅ | 启动校验、篡改可发现 |

## 4. 发布工程门禁（当前未通过）

> 详细执行记录：`docs/R1_1_B_RELEASE_VERIFICATION.md`、`docs/B3_NSIS_E2E_REPORT.md`（B1 BLOCKED / B2 PARTIAL / B3 本机 NSIS PASS、最终 BLOCKED / B4 本机 PASS，跨机器 BLOCKED）。

| 检查项 | 状态 | 验收标准 / 证据 |
|---|---|---|
| 便携版构建 | ✅ | `npm run dist` |
| 自签名开发证书 | ✅ | `scripts/sign-release.ps1`；本机 `Valid` |
| 自签名产物 | ✅ | portable + setup + win-unpacked + setup 内应用均签名 |
| 本机签名验证 | ✅ | `scripts/verify-release.ps1`；`ALL_ARTIFACTS_VERIFIED` |
| 自签名证书指纹 | ✅ | `796A6788B504519270B1D980F6616C53320395B9`；写入 `docs/V0_1_INSTALL_AND_TRUST.md` |
| 首次信任流程 | ⬜ | 文档已写；陌生机器实际导入与验证未做 |
| 证书更新流程 | ⬜ | 新旧指纹切换有提示；旧指纹不静默接受 |
| 更新包签名验证 | ✅ | 真实签名 setup 通过；篡改/错误指纹拒绝；`tests/update-verifier.test.mjs` |
| 其他机器导入自签名证书 | ⬜ | 验证安装与更新均可完成 |
| 安装包（NSIS/MSI） | 🟡 | RC 已构建；`D:\StartNightRC` 安装→同版本覆盖→卸载均通过（签名 Valid）；真实旧版升级、干净虚拟机未做 |
| 自动更新 | ✅ 本机 | 签名/防重放 manifest、下载校验、独立 Updater、真实 NSIS `/S /D=`、应用目录 + Windows 安装元数据备份/回滚、健康检查、卸载清理；故障注入通过；真实更新服务器、干净机器、重启、证书轮换未验收 |
| 真实 NSIS 更新/回滚 | ✅ 本机 | 0.1.0→0.1.1 `COMMITTED`；坏健康→`ROLLBACK_VERIFIED`；注册表/快捷方式/卸载器签名一致；用户数据库保留；证据 `B3_NSIS_E2E_20261115/final2/` |
| 版本信息 | ✅ | 应用、安装包、CHANGELOG 均为 0.1.0 |
| 变更记录 | ✅ | `CHANGELOG.md` |
| 构建产物 hash | ✅ | RC: portable `5249CECD…65F9E` / setup `EF016565…71DF2`；`R1_EVIDENCE_20261114/06_R1_1/B_release/release-manifest.json` |
| 干净 Windows 安装验收 | ⬜ | 独立机器/虚拟机 |

> **公共 CA 签名不是强制门禁**。v0.1 接受自签名，但必须完成指纹校验、首次信任、证书更新、更新包签名验证、拒绝不可信更新，并在其他机器验证导入证书后的安装/更新。

签名命令：

```powershell
npm run dist
npm run sign:release:local   # 仅本机信任
Get-AuthenticodeSignature .\release\StartNight-0.1.0-portable.exe
Get-FileHash .\release\StartNight-0.1.0-portable.exe -Algorithm SHA256
```

> 自签名证书不是公共信任证书；其他机器需手动导入 `.startnight/certs/startnight-dev.cer`。这是 v0.1 可接受的发布方式，但必须同时完成上表的首次信任、指纹与更新包签名验收。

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
| 构建产物不含密钥 / `.startnight` | ✅ | R1 产物扫描未发现密钥与 `.startnight`；每次发布仍需重复 |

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
- 自签名证书不是公共信任证书；需按首次信任/指纹流程发布
- Provider Key 不是 OS 凭据库级隔离
- Anthropic / OpenAI-compatible 为实验性接入；缺凭证场景记 BLOCKED，不阻塞承诺范围
- 1GiB 传输峰值 RSS 随文件近似线性增长，低内存机器表现与大文件流式优化待 R1.1-D
- 真实 1000+ 文件 / bge-m3 尚未留证
- 完整 WCAG 人工审计未做
- 备份未加密、无自动定时策略；备份目录按敏感数据保护
