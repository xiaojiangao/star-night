# R1.1-B3.3–B3.5 更新事务与恢复协议设计

> 日期：2026-11-15  
> 状态：Proposed（先设计，后编码）  
> 前置：B3.1/B3.2 已实现；B3.3 安装、B3.4 健康检查、B3.5 回滚未实现  
> 关联：`docs/R1_1_B_RELEASE_VERIFICATION.md`、`src/core/update-service.js`、`src/core/update-verifier.js`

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

## 11. 当前判定

- B3.1/B3.2：代码与自动化完成；待真实更新服务器集成验证。
- B3.3/B3.4/B3.5：**设计阶段，未实现。**
- B3 整体：FAIL/PARTIAL。
- v0.1：No-Go。

在编码前必须先确认本设计；编码顺序：Updater 事务框架 → 应用目录备份/安装 → 健康检查 → 回滚与数据库兼容 → 故障注入。
