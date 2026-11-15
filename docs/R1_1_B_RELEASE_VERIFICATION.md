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
| 操作 | 同一 RC setup 静默安装到 `D:\StartNightRC`，再重复安装一次；另构建当前源码 0.1.0 baseline → 0.1.1 真实 NSIS 更新 |
| 实际 | 同版本覆盖 EXIT=0；0.1.0→0.1.1 真实 `/S /D=` 更新 `COMMITTED`，应用/卸载器签名 Valid，注册表 `DisplayVersion=0.1.1`，快捷方式正确，项目数据库保留；卸载清理 |
| 结果 | **PARTIAL** |
| 说明 | 0.1.0 baseline 由当前源码构建，不是历史发布版本；历史版本→RC、Schema 迁移差异、降级安装仍需历史 artifact 和干净环境 |

历史版本→RC 与干净环境仍 BLOCKED。

## B3：自动更新

| 子项 | 状态 | 说明 |
|---|---|---|
| B3.1 更新检查 | ✅ 代码 + 测试 | `src/core/update-service.js`：拉取 manifest + detached signature，验证签名证书指纹、有效期、sequence/时间窗口、版本比较、选择 setup |
| B3.2 下载与校验 | ✅ 代码 + 测试 | 流式下载；SHA-256、大小、Authenticode、证书指纹与 manifest 一致；失败删除临时文件 |
| B3.3 静默安装 | ✅ 本机真实 NSIS PASS | 独立 updater、应用目录外运行时、真实 `/S /D=`、安装目录锁、主应用退出等待、崩溃恢复 |
| B3.4 启动健康检查 | ✅ 本机真实 NSIS PASS | 无窗口健康实例、随机端口、3 次健康、SQLite 完整性/schema、15s 崩溃窗口、2 次重试 |
| B3.5 失败回滚 | ✅ 本机真实 NSIS PASS | 应用目录备份/manifest/hash、staging 恢复、**Uninstall 注册表/快捷方式/卸载器签名恢复**、旧版健康检查、用户数据库不动 |

已实现的安全边界：

- manifest 本身使用 RSA/SHA-256 detached signature；证书指纹必须 pinned。
- 只下载 manifest 指向的 setup，校验 SHA-256 + 大小 + Authenticode + 发布者指纹。
- 篡改 manifest、错误证书、篡改安装包均拒绝。
- 更新状态：`CHECKING → UPDATE_AVAILABLE / UP_TO_DATE`、`DOWNLOADING → VERIFYING → READY / FAILED`。
- `READY` 只代表“已下载并校验”，**不代表已安装**。

自动化：`tests/update-manifest-signature.test.mjs`、`tests/update-service.test.mjs`、`tests/update-transaction.test.mjs`、`tests/update-installer.test.mjs`、`tests/update-health.test.mjs`、`tests/update-handoff.test.mjs`、`tests/update-controller.test.mjs`、`tests/file-lock.test.mjs`。

本机真实 NSIS E2E：

- `scripts/build-signed-release.mjs`：固定 Electron/electron-builder/Node 与 lockfile，签名 app/portable/setup/uninstaller，生成 `BUILD.json`（含 git clean 状态、SHA-256、签名和时间戳）。
- `scripts/e2e-nsis.mjs`：真实 setup `/S /D=` 安装 0.1.0 → Updater 更新 0.1.1 → 校验应用签名、注册表 `DisplayVersion`/卸载入口、快捷方式、项目数据库 → 静默卸载并验证清理。
- 回滚场景：真实 bad-health 0.1.1 → `ROLLBACK_VERIFIED`，应用文件、卸载注册表、快捷方式全部回到 0.1.0 快照，用户数据库保留。
- 故障注入：安装器强杀、Updater 在 INSTALLING/HEALTH_CHECK/ROLLING_BACK 强杀并恢复、卸载程序竞争、安装目录权限不足、磁盘满；结果见 `docs/B3_NSIS_E2E_REPORT.md`。
- 证据：`D:\AI workspace\R1_EVIDENCE_20261114\06_R1_1\B_release\B3_NSIS_E2E_20261115\final2\`（`BUILD.json`、`e2e-success/SUMMARY.json`、`e2e-rollback/SUMMARY.json`、`fault-*/SUMMARY.json`）。

仍缺：真实更新服务器/发布链、干净 Windows / 第二台机器、机器重启、证书轮换与跨机器首次信任。因此 **B3.3–B3.5 本机 PASS，B3 最终发布验收仍 PARTIAL，不得判 PASS**。

## B4：证书信任与轮换

| 项 | 内容 |
|---|---|
| 本机签名 | `verify-release.ps1` → `ALL_ARTIFACTS_VERIFIED` |
| 本机 TrustLocal | 当前证书已导入；`Get-AuthenticodeSignature` = Valid |
| 未受信环境 | 本机临时移除 Root/TrustedPublisher 后 `UnknownError`，更新校验 `SIGNATURE_INVALID`；恢复信任后 `Valid`。陌生机器提示仍未验证 |
| 其他机器 | 无第二台机器，BLOCKED |
| 证书轮换 | 未实现新/旧指纹切换与旧证书失效提示，BLOCKED |
| 结果 | **LOCAL PASS / CROSS-MACHINE BLOCKED** |

## 判定

- B1：BLOCKED
- B2：PARTIAL（同版本覆盖安装与当前源码 0.1.0→0.1.1 真实 NSIS 升级通过；历史发布版→RC 未验证）
- B3：本机 NSIS E2E PASS（B3.1–B3.5 真实 setup/回滚/卸载/故障注入通过）；最终 PASS 仍 BLOCKED：真实更新服务器、干净机器、机器重启、证书轮换、跨机器信任
- B4：本机 PASS；跨机器与轮换 BLOCKED
- **v0.1：No-Go**，不得签字。

## 下一批

1. 提供干净 Windows VM/机器（或启用 Sandbox），完成 B1。
2. 构建旧版本→当前 RC 的真实升级路径，验证数据/索引/配置保留，B2。
3. 按 `docs/R1_1_B3_UPDATE_TRANSACTION_DESIGN.md` 实现 Updater 事务、安装、健康检查与应用版本回滚；回滚只恢复应用版本，不动用户数据库，B3.3–B3.5。
4. 第二台机器导入 CER，验证首次信任、未信任行为、证书轮换，B4。
