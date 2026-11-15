# v0.1 安装、自签名信任与更新校验

> 状态：安装包、签名、发布清单、更新包校验与 B3.3–B3.5 更新事务核心已落地；真实 NSIS/Authenticode 更新链路、干净虚拟机、证书轮换与跨机器验证仍待完成。  
> 公共 CA 签名不是 v0.1 强制门禁。

## 1. 产物

`npm run dist` 生成：

| 产物 | 用途 |
|---|---|
| `release/StartNight-0.1.0-setup.exe` | NSIS 安装包（当前用户安装，可选择目录） |
| `release/StartNight-0.1.0-portable.exe` | 免安装便携版 |
| `release/win-unpacked/` | 解包目录，供签名与排查 |
| `release/StartNight-0.1.0-setup.exe.blockmap` | 增量更新块信息（当前未接入） |

安装包内 `StartNight.exe` 必须在打包前签名；否则只签 setup 外层，装完后应用本身仍是未签名文件。

本机流程：

```powershell
npm run dist
npm run sign:release:local
npx electron-builder --win portable nsis --x64 --prepackaged release/win-unpacked
npm run sign:release:local
npm run verify:release
```

`sign:release:local` 会创建/复用 `CN=StartNight Dev` 自签名证书并把 CER 导入本机信任；发布到其他机器用不带 `local` 的 `sign:release`，由用户自行导入证书。

## 2. 安装 / 升级 / 卸载

- **安装/升级前先完全退出 StartNight**（包括托盘/后台进程）。应用正在运行时，安装器可能停在进度页 0%，按钮全部灰化。
- 双击 setup，选择目录安装；或静默安装：
  `StartNight-0.1.0-setup.exe /S`
- 升级：关闭正在运行的 StartNight，运行新版本 setup；项目数据在项目目录的 `.startnight/`，安装器不会删除。
- 卸载：Windows「应用和功能」卸载；`deleteAppDataOnUninstall=false`，不会删除项目数据与 `~/.startnight` 配置。
- 卸载不会自动删除桌面/开始菜单快捷方式之外的用户数据，也不会清理项目目录。

## 3. 自签名证书与首次信任

发布者：`CN=StartNight Dev, O=StartNight, C=CN`  
本机证书指纹：`796A6788B504519270B1D980F6616C53320395B9`  
公开证书文件：`%USERPROFILE%\.startnight\certs\startnight-dev.cer`

其他机器首次安装前：

1. 从可信渠道取得 `.cer`，核对 SHA-256 与发布清单中的指纹一致。
2. 导入「受信任的根证书颁发机构」与「受信任的发布者」。
3. 重新打开安装包，`Get-AuthenticodeSignature` 应为 `Valid`，发布者显示 StartNight Dev。
4. 若指纹不一致、证书过期或发布者不同，**停止安装**。

> 导入自签名证书等于信任该私钥持有人。不要把证书交给不可信来源；不要用“忽略警告”代替指纹核对。

## 4. 发布清单与产物校验

```powershell
npm run verify:release
# 或指定期望指纹并生成 JSON：
powershell -File scripts/verify-release.ps1 `
  -ExpectedThumbprint 796A6788B504519270B1D980F6616C53320395B9 `
  -JsonPath release-manifest.json
```

清单包含：版本、生成时间、每个产物的字节数、SHA-256、Authenticode 状态、签名者与指纹。任一产物不是 `Valid`、或指纹不匹配，脚本以非零退出。

## 5. 更新包校验

`src/core/update-verifier.js` 与 CLI：

```bash
node src/cli.js update-verify release-manifest.json StartNight-0.1.1-setup.exe \
  --thumbprint 796A6788B504519270B1D980F6616C53320395B9 \
  --current 0.1.0
```

校验顺序：

1. manifest 版本、产品名、安装包数量。
2. 安装包 SHA-256 与字节数。
3. Windows Authenticode 状态必须为 `Valid`。
4. 实际签名者指纹必须在受信任列表中，并与 manifest 指纹一致。

拒绝场景：未配置信任、hash 不符、未签名、发布者指纹不符、manifest 指纹与实际签名不符、manifest 过期/未生效、sequence 回退、版本降级。

### 自动更新入口（B3.3–B3.5）

桌面端「帮助 → 检查更新…」。未配置更新服务器时只提示配置位置，不联网。

配置位置：`%APPDATA%\StartNight\update-config.json`，或环境变量：

```json
{
  "manifestUrl": "https://example/update/manifest.json",
  "signatureUrl": "https://example/update/manifest.sig",
  "certificateFile": "startnight-update.cer",
  "trustedThumbprints": ["796A6788B504519270B1D980F6616C53320395B9"]
}
```

流程：

1. 下载并校验签名 manifest（sequence、生效/过期时间、minCurrentVersion、证书有效期与指纹）。
2. 确认后流式下载 setup，校验字节数、SHA-256、Authenticode 与发布者指纹。
3. 再确认后，把 Updater 运行时复制到 `%LOCALAPPDATA%\StartNight\updater`（应用目录之外），主应用退出。
4. Updater 备份应用目录（manifest + SHA-256）、静默安装、启动无窗口健康实例。
5. 健康检查通过 → `COMMITTED`；失败 → 停止新版本、恢复应用目录、启动旧版本健康检查 → `ROLLBACK_VERIFIED`。
6. 备份损坏或旧版本无法启动 → `RECOVERY_REQUIRED`，保留备份、日志和数据库，不声称回滚成功。
7. 回滚只恢复应用目录；项目 `.startnight`、SQLite 数据库、Provider 配置和项目文件不参与回滚。

事务阶段、锁、健康阈值、数据库兼容规则见 `docs/R1_1_B3_UPDATE_TRANSACTION_DESIGN.md`。

已验证：

- 真实签名 setup + 正确指纹 → 通过。
- 错误指纹 → `PUBLISHER_UNTRUSTED`。
- setup 追加一个字节 → `HASH_MISMATCH`。
- 自动化测试覆盖未配置信任、未签名、manifest 篡改。

## 6. 尚未完成

- 真实 NSIS `/S /D=` 安装包替换 + Authenticode 更新链路的端到端验收；本机 updater smoke 使用模拟安装器目录复制。
- 真实更新服务器、manifest 发布与签名流水线；当前桌面端需要本地配置才能检查更新。
- 证书轮换：新证书发布、过渡期、旧指纹失效提示未实现。
- 第二台干净 Windows 机器上的安装与信任验证。
- 干净虚拟机上的覆盖升级、卸载与数据保留验收。
- 本机 updater smoke 只覆盖成功与健康失败回滚；NSIS 安装失败、安装超时、磁盘满、权限拒绝仍需真实环境注入。
- 应用目录回滚不恢复 NSIS 注册表/Add-Remove Programs 版本信息；真实升级回滚后可能显示新版本，需用旧安装器修复。该场景尚未验证。

这些未完成项继续阻塞 R1.1-B 的“通过”结论。
