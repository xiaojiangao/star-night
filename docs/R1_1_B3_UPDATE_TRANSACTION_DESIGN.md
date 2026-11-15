# R1.1-B3.3–B3.5 更新事务与恢复协议设计

> 日期：2026-11-15  
> 状态：B3.3–B3.5 核心已实现；本机真实 Electron 健康检查/回滚 smoke 通过；NSIS + Authenticode 端到端、真实更新服务器、干净机器仍未验收  
> 前置：B3.1/B3.2 已实现  
> 关联：`docs/R1_1_B_RELEASE_VERIFICATION.md`、`src/core/update-service.js`、`src/core/update-verifier.js`、`src/updater.js`、`src/core/update-installer.js`

## 0. 范围

本设计覆盖：

- 独立 updater 进程
- 应用目录备份与恢复
- 静默安装
- 新版本启动健康检查
- 应用版本回滚
- SQLite Schema 兼容策略
- Updater 自身崩溃后的恢复
- Manifest 防重放与证书轮换

不覆盖：更新服务器部署、portable 自替换、非 Windows 平台。

## 1. 核心原则

1. **主应用不替换自己。** 更新由独立 updater 进程执行；主应用只负责检查、下载、校验和发起事务。
2. **应用回滚 ≠ 数据库回滚。** 版本回滚只恢复应用目录；用户数据库、项目文件、Provider 配置、`.startnight`、最近项目历史不得整体覆盖。
3. **READY ≠ COMMITTED。** `READY` 只代表安装包下载并通过验证；`COMMITTED` 代表新版本安装、启动、健康检查和数据库兼容确认完成。
4. **事务必须先写日志再执行。** Updater 崩溃后能根据 journal 判断是否继续/回滚。
5. **旧版本可恢复性优先。** 没有验证旧版本能读取当前数据库前，不得把应用回滚当作成功。

## 1.1 崩溃一致性与幂等性（补充约束）

### transaction.json 持久化

不能直接覆盖 JSON：

1. 写 `transaction.json.tmp`；
2. `fsync` 临时文件；
3. 原子 rename 为 `transaction.json`；
4. 可能时同步父目录；
5. 每个阶段有明确检查点。

同时检查 `transaction.json` 与**实际文件状态**：

- 当前应用文件/版本/指纹
- 备份文件与 manifest
- 安装器阶段标记
- 主/Updater 进程
- 文件哈希

不能仅凭 `phase` 字段判断现场。

### 阶段幂等性

| 阶段 | 重启后的处理 |
|---|---|
| `RECEIVED` | 校验参数/锁，进入备份 |
| `BACKUP_PENDING` | 检查备份完整性，必要时重做备份 |
| `BACKUP_VERIFIED` | 保留备份，继续安装 |
| `INSTALLING` | 检查新旧应用指纹，继续或回滚 |
| `STARTING_NEW` | 检查新进程与健康状态 |
| `HEALTH_CHECK` | 继续健康检查或进入回滚 |
| `ROLLING_BACK` | 幂等恢复旧应用 |
| `RESTORING_APP` | 校验备份后恢复 |
| `ROLLBACK_VERIFIED` | 结束事务，保留最后可用备份 |
| `RECOVERY_REQUIRED` | 不自动删除任何备份，等待人工 |

任何操作必须允许重复执行而不破坏已有有效结果；不得覆盖最后一个有效备份。

## 2. 状态机

### 主应用 / Update Service

```text
IDLE
  → CHECKING
  → UPDATE_AVAILABLE | UP_TO_DATE | FAILED
  → DOWNLOADING
  → VERIFYING
  → READY
  → HANDOFF_TO_UPDATER
  → EXITED
```

主应用在 `READY` 后只负责启动 updater、传入事务参数并退出，不执行替换。

### 独立 Updater

```text
RECEIVED
  → INSTALLING
  → STARTING_NEW
  → HEALTH_CHECK
  → COMMITTED

失败：
INSTALLING | STARTING_NEW | HEALTH_CHECK
  → ROLLING_BACK
  → RESTORING_APP
  → STARTING_OLD
  → ROLLBACK_VERIFIED

旧版本无法启动、数据库不兼容或备份损坏：
  → RECOVERY_REQUIRED
```

`FAILED` 只用于更新前校验失败，不用于安装/回滚阶段；安装阶段失败必须进入 `ROLLING_BACK` 或 `RECOVERY_REQUIRED`。

## 3. 独立 Updater 进程

要求：

- Updater 不依赖主应用进程存活；主应用退出后继续运行。
- Updater 可执行文件/脚本必须位于**应用目录之外**（例如 `%LOCALAPPDATA%\StartNight\updater\`），否则无法替换自身所在目录。
- Updater 拥有独立日志：

```text
%LOCALAPPDATA%\StartNight\updater\updater.log
%LOCALAPPDATA%\StartNight\updater\transaction.json
%LOCALAPPDATA%\StartNight\updater\backups\<version>-<timestamp>\
```

- 事务文件原子写入（temp + rename），包含：

```json
{
  "transactionId": "...",
  "phase": "INSTALLING",
  "fromVersion": "0.1.0",
  "toVersion": "0.1.1",
  "installDir": "D:\\StartNight",
  "backupDir": "...",
  "installer": "...",
  "mainPid": 1234,
  "updaterPid": 2345,
  "schemaBefore": 30,
  "schemaAfter": null,
  "createdAt": 0,
  "updatedAt": 0,
  "attempts": 1,
  "error": null
}
```

- Updater 启动时先读取 journal：
  - `COMMITTED` / `ROLLBACK_VERIFIED` → 清理旧备份并退出。
  - `INSTALLING` / `STARTING_NEW` / `HEALTH_CHECK` → 检查安装器/主进程状态；超时或异常进入 `ROLLING_BACK`。
  - `ROLLING_BACK` / `RESTORING_APP` / `STARTING_OLD` → 继续回滚。
  - `RECOVERY_REQUIRED` → 不自动删除任何备份，等待人工。
- 任何阶段不得删除最后一个可恢复的备份。

### 事务目录与锁

```text
transactions/<transactionId>/
  transaction.json
  backup/
  manifest.json
  backup.sha256
  updater.log
```

- `transaction.json` 原子写入；
- `manifest.json` 记录原/目标版本、文件相对路径、大小、SHA-256、备份时间、事务 ID；
- `backup.sha256` 记录 manifest 自身 hash；
- 恢复前必须校验 `backup.sha256`、manifest 和每个文件；缺失/不一致不得进入 `ROLLBACK_VERIFIED`。

锁：

- Updater 全局互斥锁（系统级文件锁/独占文件），防止两个 Updater 并行。
- 安装目录锁：主应用退出时释放；Updater 持有，防止主应用与 Updater 同时修改安装目录。
- 数据库迁移锁与应用替换锁分离：不能因为更新锁住数据库，导致正在运行的项目写入被阻塞。
- 过期锁只有在确认持有进程不存在且超过安全时间后才可清理。

## 4. 应用目录备份边界

只备份**应用程序目录**：

```text
<installDir>/
  StartNight.exe
  resources/
  locales/
  *.dll
  Uninstall StartNight.exe
```

不备份：

- 项目目录及其 `.startnight/`
- `~/.startnight/`（Provider 配置、证书、项目历史、update state）
- 用户 Documents 下的项目
- 任何 SQLite 项目数据库

规则：

- 如果项目根目录等于安装目录（或 `.startnight` 在安装目录内），更新前必须拒绝/警告，避免把用户数据卷入应用回滚。
- 备份复制到 updater 目录，带版本、时间、文件数；完成后写 manifest（hash/大小）。
- 安装前验证备份完整；备份失败则不安装。
- 备份 manifest 至少记录：原版本、目标版本、文件相对路径、大小、SHA-256、备份时间、事务 ID。
- 恢复前必须验证 `backup.sha256` + manifest + 每个文件 hash；不能出现“备份缺失但显示回滚成功”。

## 5. 安装与健康检查

### 安装

- 主应用退出后，Updater 等待主进程结束（超时则终止/取消）。
- 执行 setup 静默安装到原安装目录。
- 安装失败/超时/退出码非 0 → `ROLLING_BACK`。

### 启动新版本

- 使用安装后的 `StartNight.exe --health-check --port-file <temp>` 启动一个受控实例。
- 设置启动超时（如 30s）和崩溃检测。

### 健康检查必须覆盖

- 进程成功启动并保持存活；
- `/api/health` 正常响应；
- 核心 IPC/API 可用；
- SQLite 可正常打开；
- 核心服务初始化成功；
- 在限定时间内无崩溃/无未处理错误；
- Schema 版本符合预期。

仅“进程存在”不算健康。

明确默认阈值（可在发布配置调整）：

- 启动超时：30s
- `/api/health` 连续成功：3 次，间隔 1s
- SQLite 打开 + `PRAGMA integrity_check` 通过
- 核心服务初始化：健康响应包含 schemaVersion / providers
- Schema 兼容检查：通过
- 崩溃监控窗口：启动后 15s 内无异常退出/未处理错误
- 健康检查最大重试：2 次；仍失败进入回滚
- 健康检查期间 UI 必须显示“安装中/检查中”，不得显示“更新完成”

## 6. SQLite Schema 兼容策略

### Expand / Contract

| 变更 | 更新策略 |
|---|---|
| 新增可选表/列 | 可随新版本升级；旧版本通常可读 |
| 删除列/表、重命名、改变语义 | 延后到确认旧版本不再需要回滚 |
| 不可逆数据迁移 | 单独设计恢复机制，不能自动回滚 |
| 新版本运行期间新写入的数据 | 应用回滚时不得覆盖/丢弃 |

### 更新前检查

- Updater/新版本读取项目数据库的 `schema_migrations`。
- 更新 manifest 必须声明：

```json
{
  "schemaCompatibility": {
    "minCurrent": 30,
    "maxCurrent": 30,
    "strategy": "additive",
    "rollbackReadable": true
  }
}
```

- 如果任一已检查项目数据库不满足：
  - `strategy=breaking` 或 `rollbackReadable=false` → 禁止自动回滚，更新前要求用户显式确认或拒绝自动更新。
  - 数据库无法打开/版本未知 → `RECOVERY_REQUIRED`，不要继续。

### 回滚判断

- 若新版本已经执行了不可逆迁移，旧版本无法读取：**不启动旧版本**，进入 `RECOVERY_REQUIRED`，保留新版本、旧应用备份、数据库和日志。
- 不得为了“回滚成功”而恢复旧数据库副本覆盖新数据。

## 7. 回滚状态机

```text
INSTALLING / STARTING_NEW / HEALTH_CHECK
  → ROLLING_BACK
  → RESTORING_APP
  → STARTING_OLD
  → ROLLBACK_VERIFIED
```

每一步写 journal：

- `ROLLING_BACK`：停止新版本进程；不碰数据库。
- `RESTORING_APP`：用备份恢复应用目录；验证 exe 签名/版本。
- `STARTING_OLD`：启动旧版本健康检查。
- `ROLLBACK_VERIFIED`：旧版本健康检查通过；保留备份 24h/到下次成功更新，再清理。
- 旧版本启动失败 → `RECOVERY_REQUIRED`。

回滚不得：

- 删除/覆盖项目 `.startnight`
- 恢复旧数据库快照
- 删除用户新写入的数据
- 把“数据库不兼容”伪装成成功

## 8. Manifest 防重放

在 manifest 中增加并校验：

- `version` 单调递增（不能降级）
- `publishedAt` / `expiresAt`
- `minCurrentVersion`
- `sequence` 或 `nonce`，客户端记录最后接受的版本/sequence
- 过期、过旧、低于当前版本的 manifest 一律拒绝
- 时钟异常时以本地记录的 lastAcceptedVersion/sequence 为主

## 9. 证书轮换

不能只改 pinned 指纹。建议：

- 当前信任根签名的 **rotation manifest** 声明 new cert、生效时间、过渡期、旧证书撤销时间。
- 过渡期允许旧/新证书同时被接受，但更新包必须由新证书签名，rotation manifest 由旧根签名。
- 旧证书撤销后，旧签名包拒绝。
- 普通更新包不得修改信任根；信任根变更必须显式轮换流程。
- 保留吊销列表/最后可信版本，防止攻击者用旧证书重放。

## 10. 故障注入与验收

### B3.3 安装

- 正常安装→新版本启动
- 安装器退出码非 0
- 安装中断/超时
- 主应用未退出
- 磁盘空间不足
- 权限拒绝

### B3.4 健康检查

- 新版本启动成功且 API/DB 正常
- 启动崩溃
- API 不响应
- SQLite 打不开
- Schema 版本不符
- 超时

### B3.5 回滚

- 安装失败 → 旧版本恢复并启动
- 新版本健康检查失败 → 旧版本恢复并启动
- 旧版本也启动失败 → RECOVERY_REQUIRED，备份保留
- 数据库不可逆迁移 → 不自动回滚
- 备份损坏 → RECOVERY_REQUIRED
- Updater 被强杀后重新启动，能识别未完成事务并继续/回滚

### 数据库

- 兼容 additive 升级：旧版本可回滚读取
- 不兼容迁移：拒绝自动回滚，进入恢复流程
- 新版本运行期间新增数据在回滚后仍存在

### 证据

每个场景记录：

```text
环境 → 操作 → 预期 → 实际 → 日志 → journal → 进程/端口 → 数据库 schema → PASS/FAIL
```

失败重跑不得覆盖原始证据。

## 11. 实现映射

| 约束 / 阶段 | 实现 |
|---|---|
| 原子 `transaction.json` | `src/core/update-transaction.js`：temp + `fsync` + rename + 目录 fsync（尽力）；journal 不能单独作为现场结论 |
| 幂等阶段 / 崩溃恢复 | 显式状态机与 `recover()`；按实际应用指纹、备份 hash/文件数、版本重建决策；测试 `tests/update-transaction.test.mjs` |
| 备份完整性证明 | `manifest.json` + `backup.sha256` + 每个文件 SHA-256；`verifyBackup()` 失败不得进入 `ROLLBACK_VERIFIED` |
| 应用目录备份/恢复 | `src/core/application-backup.js`：只复制安装目录；恢复前验证、staging、原子换目录、失败还原；不碰项目 `.startnight` |
| 独立 Updater | `src/updater.js` + `src/core/update-handoff.js`：运行时复制到应用目录之外，`ELECTRON_RUN_AS_NODE` 启动；重新校验已签名 manifest 与安装包 |
| 锁 | Updater 全局锁、安装目录锁、独立数据库迁移锁；主应用启动持有安装目录锁，退出释放；`src/core/file-lock.js` 用于每数据库迁移锁 |
| 静默安装 | `runInstallerProcess()`：`setup.exe /S /D=<installDir>`，超时/非 0 退出进入回滚 |
| 健康检查 | `src/core/update-health.js`：30s 启动、3 次连续 `/api/health`、SQLite 完整性/schema、15s 崩溃窗口、2 次重试；健康实例无窗口、随机端口 |
| 应用回滚 | `UpdateInstaller._rollback()`：停止新版本、验证备份、恢复应用目录、启动旧版本并健康检查；旧版失败进入 `RECOVERY_REQUIRED` |
| Schema 兼容 | `src/core/update-database.js` 读取 manifest `schemaCompatibility`；只读预检；不可逆/不可回读需显式确认且禁止自动应用回滚 |
| Manifest 防重放 | sequence、publishedAt、expiresAt、minCurrentVersion、证书有效期；持久化最后接受 sequence/version；测试拒绝旧 sequence/降级/过期 |
| Windows 安装状态 | `src/core/windows-install.js`：更新前快照 Uninstall 注册表全量值/默认值/快捷方式/卸载器签名；安装后校验 `DisplayVersion`/`DisplayName`/卸载入口/签名；回滚后逐项恢复并校验，不一致进入 `RECOVERY_REQUIRED` |
| 更新/卸载竞争 | 更新前检测安装目录内的卸载程序进程，发现即拒绝；安装目录锁 + 元数据快照应对中途竞争 |
| 可重复构建 | `scripts/build-signed-release.mjs`：固定 electronDist、lockfile、Node/Electron/electron-builder 版本；`BUILD.json` 记录 git clean、SHA-256、签名/时间戳 |
| 主应用入口 | `desktop/main.js` 菜单「检查更新…」、下载校验、交接、退出；启动时恢复未完成事务、展示上次结果；安装目录锁阻止更新中启动 |
| 更新服务器配置 | `%APPDATA%\StartNight\update-config.json` 或 `STARTNIGHT_UPDATE_*` 环境变量；未配置时不联网 |

## 12. 当前判定

- B3.1/B3.2：代码与自动化完成；待真实更新服务器集成验证。
- B3.3/B3.4/B3.5：**本机真实 NSIS E2E PASS**。真实签名 0.1.0 setup 安装 → Updater 使用真实 `/S /D=` 更新到 0.1.1 → 健康检查 → 校验应用/卸载器签名、卸载注册表、快捷方式、项目数据库 → 静默卸载清理。健康失败回滚验证了应用文件 + Windows 安装元数据 + 用户数据库保留。
- 故障注入：安装器强杀、Updater 在 INSTALLING/HEALTH_CHECK/ROLLING_BACK 强杀后恢复、卸载竞争、权限不足、磁盘满均得到明确结果（回滚/提交/FAILED/RECOVERY_REQUIRED，无假成功）。
- 仍未完成：真实更新服务器/manifest 发布链、干净 Windows 虚拟机、机器重启恢复、证书轮换、跨机器首次信任。
- 已知限制：0.1.0 baseline 是从当前源码构建的测试 baseline，不是历史发布版；NSIS 回滚恢复应用目录/卸载注册表/快捷方式，但不声称恢复系统上所有可能的安装器临时状态。
- B3 整体：**本机 PASS，最终发布验收 BLOCKED**，不得判 PASS。
- v0.1：No-Go。

本机真实 NSIS 证据：`D:\AI workspace\R1_EVIDENCE_20261114\06_R1_1\B_release\B3_NSIS_E2E_20261115\final2\`  
详见 `docs/B3_NSIS_E2E_REPORT.md`。
