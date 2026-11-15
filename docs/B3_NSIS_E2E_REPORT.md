# B3-NSIS-REAL-E2E 验收记录

> 日期：2026-11-15  
> 代码基线：`d97d1788ead51f562ebae3622a7eadfffdef09fd`（最终构建时工作区干净）  
> 结论：**本机真实 NSIS 更新、回滚、卸载与主要故障注入 PASS；干净 Windows、机器重启、证书轮换与跨机器信任 BLOCKED。B3.3–B3.5 本机 PASS，B3 整体仍不能判最终 PASS。**  
> 证据根目录：`D:\AI workspace\R1_EVIDENCE_20261114\06_R1_1\B_release\B3_NSIS_E2E_20261115\final2\`

## 1. 可重复签名构建

构建命令：

```powershell
node scripts/build-signed-release.mjs --version 0.1.0 --output <evidence>\final2\0.1.0
node scripts/build-signed-release.mjs --version 0.1.1 --output <evidence>\final2\0.1.1
node scripts/build-signed-release.mjs --version 0.1.1 --output <evidence>\final2\bad-health-0.1.1 --break-health
```

固定环境（写入每个 `BUILD.json`）：

| 项 | 值 |
|---|---|
| Node / npm | v24.14.0 / 10.2.1 |
| Electron | 45.3.2 |
| electron-builder | 26.18.0 |
| Electron 来源 | `node_modules/electron/dist`（不联网下载/解包） |
| package-lock SHA-256 | `6e4dcc14aa98170ee453433fec70c8c4258893a58873b8dbc00d1ce8f5fcb081` |
| Git clean | 是（`status=""`，diff SHA-256 为空树） |
| 证书指纹 | `796A6788B504519270B1D980F6616C53320395B9` |
| 签名 | `Valid`，DigiCert RFC3161 时间戳 |
| 签名覆盖 | `StartNight.exe`、portable、setup、生成 setup 时的 uninstaller（`eb-sign.cjs`） |

RC 产物：

| 产物 | 字节 | SHA-256 |
|---|---:|---|
| 0.1.0 setup | 121,686,032 | `40c31d276060cab8503490558d64fff3b7d7665bfc1dbb8a353accf91da87781` |
| 0.1.1 setup | 121,686,160 | `bd7284299070dc51e4a133862c23a21702365314e6191bc035d1cd890906c081` |
| bad-health 0.1.1 setup | 121,686,200 | `37739e830eac1c93436b8d01a3167f627aa37f92106ef6b4d9fa1edb7dc0fe9c` |

### 重复构建

在独立 worktree 对同一 commit `d97d178` 重建 0.1.1：

- 版本、文件版本、签名状态、指纹、时间戳均一致；
- setup SHA-256 不同（`42c1eddd…`，121,587,080 字节 vs `bd728429…`，121,686,160 字节）。

结论：构建流程可重复，但**不是逐字节可复现**。Authenticode/RFC3161 时间戳和 NSIS 压缩/时间戳会导致产物 hash 变化；发布验证必须以每次 `BUILD.json` 记录的 hash 为准，不能假设相同输入产生相同 setup hash。

## 2. 真实 NSIS 成功更新

命令：

```powershell
node scripts/e2e-nsis.mjs --scenario success `
  --baseline-build <evidence>\final2\0.1.0 `
  --update-build <evidence>\final2\0.1.1 `
  --root <evidence>\final2\e2e-success
```

结果：**PASS**

- 0.1.0 setup `/S /D=<test install>` 安装成功，退出码 0。
- Updater 使用真实 `StartNight-0.1.1-setup.exe`、真实 `/S /D=`，事务 `COMMITTED`。
- 应用文件版本 0.1.1；`StartNight.exe`、`Uninstall StartNight.exe` 签名 `Valid`，指纹一致。
- 注册表：`DisplayName=StartNight 0.1.1`、`DisplayVersion=0.1.1`、卸载入口存在。
- 开始菜单、桌面快捷方式存在且指向当前 exe。
- 项目 SQLite 中的 `e2e_marker` 保留。
- 静默卸载退出码 0；安装目录、注册表卸载键、两个快捷方式均清理。

## 3. 真实 NSIS 回滚（健康检查失败）

命令：

```powershell
node scripts/e2e-nsis.mjs --scenario rollback `
  --baseline-build <evidence>\final2\0.1.0 `
  --update-build <evidence>\final2\bad-health-0.1.1 `
  --root <evidence>\final2\e2e-rollback
```

结果：**PASS**

- 0.1.1 安装完成但健康实例退出；Updater 进入 `ROLLING_BACK`。
- 应用目录从备份恢复，版本回到 0.1.0。
- **Windows 安装元数据恢复**：注册表值、默认值、快捷方式与更新前快照逐项一致；`DisplayName=StartNight 0.1.0`、`DisplayVersion=0.1.0`。
- 旧版本 `StartNight.exe` / `Uninstall StartNight.exe` 签名 `Valid`。
- 旧版本健康检查通过，事务 `ROLLBACK_VERIFIED`。
- 项目 SQLite `e2e_marker` 保留；项目数据库没有随应用回滚。
- 静默卸载退出码 0；目录、注册表、快捷方式清理。

## 4. 故障注入

脚本：`scripts/e2e-fault-injection.mjs`。每个 case 独立目录，保留 `SUMMARY.json`、事务 journal、元数据快照和日志。

| case | 注入 | 结果 | 证据 |
|---|---|---|---|
| `installer-kill` | 安装中强杀 setup.exe | `ROLLBACK_VERIFIED`，回到 0.1.0，元数据与签名一致 | `final2/fault-installer-kill` |
| `updater-kill-install` | `INSTALLING` 阶段强杀 Updater + setup，再 `--recover` | `COMMITTED`，0.1.1，元数据一致，用户数据保留 | `final2/fault-updater-kill-install` |
| `updater-kill-health` | `HEALTH_CHECK` 阶段强杀 Updater + 健康实例，再 `--recover` | `COMMITTED`，0.1.1，元数据一致 | `final2/fault-updater-kill-health` |
| `updater-kill-rollback` | `ROLLING_BACK` 阶段强杀，再 `--recover` | `ROLLBACK_VERIFIED`，回到 0.1.0，元数据一致 | `final2/fault-updater-kill-rollback` |
| `uninstaller-guard` | 卸载程序进程运行时发起更新 | `FAILED / UNINSTALL_IN_PROGRESS`，应用与注册表不变 | `final2/fault-uninstaller-guard-3` |
| `permission-denied` | 安装目录拒绝写入 | `FAILED / EPERM`，未替换应用，未声称成功 | `final2/fault-permission` |
| `disk-full` | 3GB VHD，剩 1MB，更新包额外 250MB | `RECOVERY_REQUIRED / ENOSPC`，未声称成功；部分安装状态与备份保留 | `final2/fault-disk-full-3` |
| 机器重启恢复 | 安装/回滚中重启机器 | **BLOCKED**，未重启开发机 | — |
| 干净 Windows | 无历史配置/证书 | **BLOCKED**，无 VM/ISO/第二台机器 | — |

补充：

- 未信任证书：临时移除本机 Root/TrustedPublisher 后，`Get-AuthenticodeSignature` 为 `UnknownError`，`verifyUpdateArtifact` 返回 `SIGNATURE_INVALID`；随后恢复信任并复核 `Valid`。
- 过期证书：未构造过期签名证书，**未验证**。
- 证书轮换/旧证书撤销：**未实现，BLOCKED**。
- 跨机器首次信任：**BLOCKED**。

## 5. Windows 安装状态覆盖

更新前 `windows-install-before.json` 记录：

- HKCU Uninstall 键全量值：名称、类型、值（含 UTF-8 `Comments`）、默认值；
- `DisplayName`、`DisplayVersion`、`DisplayIcon`、`UninstallString`、`QuietUninstallString`、`Publisher`、`EstimatedSize`；
- 开始菜单/桌面快捷方式路径、目标、参数、工作目录、图标；
- `StartNight.exe` 与 `Uninstall StartNight.exe` 的 Authenticode 状态/指纹。

回滚后逐项比较；任一不一致 → `RECOVERY_REQUIRED`，不报告回滚成功。

## 6. 已知限制

1. 0.1.0 baseline 是从当前源码构建的测试 baseline，不是历史上已发布的 0.1.0；真实旧版→RC 升级仍需历史 artifact。
2. 未在干净 Windows / 第二台机器验证首次信任、未受信安装提示和跨机器更新。
3. 未执行机器重启恢复；磁盘满已用 VHD 验证，结果为显式 `RECOVERY_REQUIRED`。
4. 证书轮换、旧证书撤销列表、过渡期双证书接受未实现。
5. NSIS 回滚会恢复应用目录与卸载注册表/快捷方式；安装器自身在系统其他位置可能留下的临时状态未纳入。当前实现明确不声称“完全回滚 Windows 所有状态”。

## 7. 判定

| 项 | 状态 |
|---|---|
| 可重复签名构建 | ✅ 本机 PASS |
| 真实 NSIS 更新 | ✅ 本机 PASS |
| 真实 NSIS 回滚 + Windows 元数据 | ✅ 本机 PASS |
| 安装/更新/回滚/卸载签名 | ✅ 本机 PASS |
| 安装器/Updater 强杀、权限、磁盘满、卸载竞争 | ✅ 本机 PASS（磁盘满为显式 RECOVERY_REQUIRED） |
| 机器重启恢复 | ⬜ BLOCKED |
| 干净 Windows / 跨机器信任 | ⬜ BLOCKED |
| 证书轮换 | ⬜ BLOCKED |
| B3 整体 | 🟡 本机 PASS，最终 PASS 仍 BLOCKED |
| v0.1 | **No-Go** |
