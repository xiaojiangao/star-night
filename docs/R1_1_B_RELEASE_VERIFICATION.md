# R1.1-B 发布验证记录

> 日期：2026-11-15  
> 范围：干净环境、覆盖升级、自动更新、证书信任  
> 结论：**No-Go with blockers**。本机安装/卸载与签名验证通过，但干净环境、真正升级、自动更新、跨机器信任仍未通过。  
> 原始证据：`D:\AI workspace\R1_EVIDENCE_20261114\06_R1_1\B_release\`

## 环境

- Windows 11 Pro 10.0.26200 x64
- Node v24.14.0
- Electron 45.3.2 / electron-builder 26.18.0
- Release candidate:
  - portable: `5249CECD7F175745F1C6C3F15F7B21665A114D9041FC9B58AA87C47F79965F9E`
  - setup: `EF016565163FB369CC9D679C7F3656627E8F9971AC4DE31C46E90F5214271DF2`
- 证书指纹：`796A6788B504519270B1D980F6616C53320395B9`

## B1：干净 Windows 环境

| 项 | 内容 |
|---|---|
| 环境 | 当前开发机，不是干净 VM |
| 操作 | 检查 Windows Sandbox / Hyper-V 可用性 |
| 预期 | 独立干净 Windows，无 Node/Python，首次安装、启动、数据初始化、卸载 |
| 实际 | Windows Sandbox `Containers-DisposableClientVM` = Disabled；Hyper-V enabled 但无 VM/ISO |
| 结果 | **BLOCKED** |
| 证据 | 本文件；未执行干净环境安装 |

不能用本机安装替代。

## B2：覆盖升级

| 项 | 内容 |
|---|---|
| 操作 | 同一 RC setup 静默安装到 `D:\StartNightRC`，再重复安装一次 |
| 实际 | 首次 EXIT=0；重复安装 EXIT=0；安装后 exe `Valid`、版本 0.1.0；随后静默卸载 EXIT=0，应用移除 |
| 结果 | **PARTIAL** |
| 说明 | 这是同版本覆盖安装，不是旧版→RC 的真实升级；未验证 schema 迁移、配置文件、索引、数据库、降级安装 |

真实升级需要旧版本 artifact 和干净环境，仍 BLOCKED。

## B3：自动更新

| 子项 | 状态 | 说明 |
|---|---|---|
| B3.1 更新检查 | ✅ 代码 + 测试 | `src/core/update-service.js`：拉取 manifest + detached signature，验证签名证书指纹、有效期、sequence/时间窗口、版本比较、选择 setup |
| B3.2 下载与校验 | ✅ 代码 + 测试 | 流式下载；SHA-256、大小、Authenticode、证书指纹与 manifest 一致；失败删除临时文件 |
| B3.3 静默安装 | 🟡 代码 + 单元/集成测试 | 独立 updater、应用目录外运行时、`/S /D=`、安装目录锁、主应用退出等待、崩溃恢复；未用真实 NSIS 安装包端到端 |
| B3.4 启动健康检查 | 🟡 代码 + 真实 Electron smoke | 无窗口健康实例、随机端口、3 次健康、SQLite 完整性/schema、15s 崩溃窗口、2 次重试；本机 unpacked 应用通过 |
| B3.5 失败回滚 | 🟡 代码 + 真实 Electron smoke | 应用目录备份/manifest/hash、staging 恢复、旧版健康检查、用户数据库不动；健康失败回滚已实测，NSIS 端到端未测 |

已实现的安全边界：

- manifest 本身使用 RSA/SHA-256 detached signature；证书指纹必须 pinned。
- 只下载 manifest 指向的 setup，校验 SHA-256 + 大小 + Authenticode + 发布者指纹。
- 篡改 manifest、错误证书、篡改安装包均拒绝。
- 更新状态：`CHECKING → UPDATE_AVAILABLE / UP_TO_DATE`、`DOWNLOADING → VERIFYING → READY / FAILED`。
- `READY` 只代表“已下载并校验”，**不代表已安装**。

自动化：`tests/update-manifest-signature.test.mjs`、`tests/update-service.test.mjs`、`tests/update-transaction.test.mjs`、`tests/update-installer.test.mjs`、`tests/update-health.test.mjs`、`tests/update-handoff.test.mjs`、`tests/update-controller.test.mjs`、`tests/file-lock.test.mjs`。

本机真实 Electron smoke：

- `scripts/smoke-health-mode.mjs`：打包/解包应用无窗口启动，随机端口，`/api/health?probeRoot=` 返回 `integrity=ok`、schema 30。
- `scripts/smoke-updater.mjs`：真实应用文件 + 模拟安装器目录复制；成功场景 `COMMITTED` 到 0.1.1，健康失败场景 `ROLLBACK_VERIFIED` 回 0.1.0，两次用户数据库标记均保留。
- 注意：本机 smoke 使用现有 `release/win-unpacked`，应用资源从当前工作区刷新；它不是重新签名的 NSIS 发布候选，不能替代 B1/B2 的真实安装/升级证据。
- 证据：`D:\AI workspace\R1_EVIDENCE_20261114\06_R1_1\B_release\updater-smoke-20261115-4\`。

仍缺：NSIS setup 真实替换、真实更新服务器/发布链、干净虚拟机、证书轮换与跨机器信任。因此 **B3 整体仍 PARTIAL，不得判 PASS**。

## B4：证书信任与轮换

| 项 | 内容 |
|---|---|
| 本机签名 | `verify-release.ps1` → `ALL_ARTIFACTS_VERIFIED` |
| 本机 TrustLocal | 当前证书已导入；`Get-AuthenticodeSignature` = Valid |
| 未受信环境 | 未执行；未验证陌生机器导入前安装器提示 |
| 其他机器 | 无第二台机器，BLOCKED |
| 证书轮换 | 未实现新/旧指纹切换与旧证书失效提示，BLOCKED |
| 结果 | **LOCAL PASS / CROSS-MACHINE BLOCKED** |

## 判定

- B1：BLOCKED
- B2：PARTIAL（同版本覆盖安装通过；真实升级未验证）
- B3：PARTIAL（B3.1–B3.5 核心已实现并测试；真实 NSIS/Authenticode 安装替换、真实更新服务器、干净机器未完成）
- B4：本机 PASS；跨机器与轮换 BLOCKED
- **v0.1：No-Go**，不得签字。

## 下一批

1. 提供干净 Windows VM/机器（或启用 Sandbox），完成 B1。
2. 构建旧版本→当前 RC 的真实升级路径，验证数据/索引/配置保留，B2。
3. 按 `docs/R1_1_B3_UPDATE_TRANSACTION_DESIGN.md` 实现 Updater 事务、安装、健康检查与应用版本回滚；回滚只恢复应用版本，不动用户数据库，B3.3–B3.5。
4. 第二台机器导入 CER，验证首次信任、未信任行为、证书轮换，B4。
