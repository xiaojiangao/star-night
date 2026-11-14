# v0.1 数据库备份、恢复与迁移回滚设计

> 版本：v0.1.0  
> 状态：R1.1-A 已实现，自动化验收通过；真实安装/升级场景证据见 R1.1 验收记录。  
> 关联：`docs/V0_1_FREEZE.md`、`docs/V0_1_RELEASE_CHECKLIST.md`、`docs/V0_1_R1_1_PLAN.md`

## 1. 目标

备份不是“导出按钮”的别名。它必须让用户在一台新机器、新目录或数据库损坏后，恢复出一个**可打开、可检索、可继续工作**的项目状态。

设计要求：

1. **一致性**：备份得到的数据库是某个时间点的一致快照，不是复制中的半写文件；正确处理 WAL。
2. **可校验**：恢复前验证文件完整性和内容计数，篡改必须被发现。
3. **可迁移**：可以恢复到任意新目录；项目根路径、集合根与文件夹来源重新绑定。
4. **可回滚**：恢复失败不能破坏目标目录原有状态；迁移失败不能把旧库留在半迁移状态。
5. **最小泄露**：Provider 密钥、外部个人集合源文件不进入备份；备份不用于分享或同步。

## 2. 备份内容

| 内容 | 是否包含 | 说明 |
|---|---|---|
| SQLite 主库 | ✅ | 通过 `VACUUM INTO` 生成一致快照 |
| 项目规则 `.startnight/rules.md` | ✅ | 单独复制并校验 |
| 项目文件元数据 `files` | ✅ | 相对路径、hash、索引状态 |
| 文本片段 `chunks` / FTS | ✅ | 随主库快照 |
| Embedding `chunk_vectors` | ✅ | 随主库快照；无需恢复后重算（模型可用时） |
| Memory / Memory events / links | ✅ | 项目与个人**记忆元数据**均在库内 |
| Runs / Steps / Agent runs / Agent messages | ✅ | 会话与执行轨迹 |
| Jobs / ToolCalls / Clarifications / Citations | ✅ | 任务、工具调用、澄清、证据引用 |
| Audit log / Outbox / Sync ops | ✅ | 审计与未完成同步状态 |
| 知识库集合与来源元数据 | ✅ | 含个人集合记录；外部根路径不复制 |
| Provider 配置与密钥 | ❌ | `~/.startnight/providers.json` / `provider.key` 不在备份内 |
| 项目源文件 | ❌ | 用户文件不复制；引用保留原文 quote，缺失文件可重新索引/同步 |
| 外部个人集合源文件 | ❌ | 只保留集合元数据，不复制其根目录 |
| 同步包 / 导出包 | ❌ | 那是分享格式；备份是本地灾难恢复格式 |

> 备份包含个人集合的元数据和可能的个人记忆，因此备份目录本身按敏感数据处理，不应上传或分享。

## 3. 目录格式

```
<backup-dir>/
  startnight.db      # VACUUM INTO 生成的一致快照
  rules.md           # 可选；存在时复制
  manifest.json      # 版本、项目、计数、SHA-256
```

`manifest.json` 关键字段：

```json
{
  "schemaVersion": 1,
  "appSchemaVersion": 30,
  "createdAt": 1760000000000,
  "project": { "id": "...", "name": "...", "rootName": "..." },
  "sourceFilesIncluded": false,
  "indexIncluded": true,
  "providerConfigIncluded": false,
  "checksums": { "startnight.db": "...", "rules.md": "..." },
  "counts": {
    "projects": 1, "files": 12, "chunks": 88, "chunk_vectors": 88,
    "memories": 7, "runs": 3, "jobs": 4, "tool_calls": 5,
    "citations": 9, "agent_runs": 2, "agent_messages": 18
  }
}
```

`counts` 覆盖关键表；读取时缺失表记为 `null`，恢复时按 manifest 逐项比对。

## 4. 创建流程

1. 校验备份目录**不在项目目录内**，且目标不存在（拒绝静默覆盖）。
2. 在 `<backup-dir>.tmp-<pid>-<timestamp>` 暂存。
3. 在项目的唯一 SQLite 连接上执行 `VACUUM INTO '<stage>/startnight.db'`。
   - WAL 模式下这是安全的在线快照。
   - 不复制 `-wal` / `-shm`，避免半写状态。
4. 如存在 `.startnight/rules.md`，复制到暂存目录。
5. 只读打开快照，执行 `PRAGMA integrity_check` 和计数。
6. 写 `manifest.json`（含每个文件的 SHA-256）。
7. 原子重命名暂存目录为最终目录；失败清理暂存。

并发语义：备份反映 `VACUUM INTO` 开始时刻的一致状态。备份过程中新写入的数据不保证进入本次备份；这是可接受的时间点语义，不做在线增量备份。

## 5. 校验流程

`verifyProjectBackup`：

1. `manifest.json` 与 `startnight.db` 必须存在。
2. manifest 版本必须支持（当前 `1`）。
3. 对 `manifest.checksums` 中每个文件重新计算 SHA-256。
4. 只读打开数据库，`PRAGMA integrity_check` 必须为 `ok`。
5. manifest 中每个表的计数必须与快照一致。

任一失败抛出 `BackupError`，带稳定错误码：`BACKUP_INCOMPLETE`、`MANIFEST_INVALID`、`MANIFEST_VERSION`、`CHECKSUM_FILE_MISSING`、`CHECKSUM_MISMATCH`、`DB_INTEGRITY`、`COUNT_MISMATCH`。

## 6. 恢复流程

恢复到**用户指定的新目录**是主路径：

1. 先完整执行校验；校验失败不接触目标目录。
2. 若目标已有 `.startnight`：
   - 未传 `force` → `TARGET_EXISTS`，不覆盖。
   - `force` → 先改名为 `.startnight.before-restore-<timestamp>`。
3. 创建新 `.startnight`，复制 `startnight.db` 与 `rules.md`。
4. `rebindProjectDatabase` 在事务内更新：
   - `projects.root` / `projects.name`
   - 项目集合 `kb_collections.root`
   - 文件夹来源 `kb_sources.uri`
   - 然后执行缺失迁移。
5. `openProject` 按正常启动路径打开并执行启动恢复；再次校验完整性与计数。
6. 成功后保留 `.startnight.before-restore-*`，由用户决定删除。
7. 任一步失败：删除新 `.startnight`，把旧目录改名回原位，再抛出原始错误。

> 恢复不会把源文件复制到新目录。引用中的 `quote`、定位与文件元数据仍在；预览缺失文件会明确报错，重新索引或同步后恢复。

## 7. 迁移失败回滚

启动和恢复时都走 `migrateWithRollback`：

1. 读取当前 `schema_migrations` 最大版本。
2. 若 `0 < 当前版本 < SCHEMA_VERSION`，先 `VACUUM INTO` 生成
   `<dbPath>.pre-migrate-<from>-<timestamp>.db`。
3. 每个迁移仍在独立事务中执行：`BEGIN → up → 记录版本 → COMMIT`；失败 `ROLLBACK`。
4. 若任一迁移失败：
   - 关闭连接；
   - 删除主库与 `-wal` / `-shm`；
   - 用迁移前快照覆盖主库；
   - 错误对象带 `migrationRolledBack`、`migrationSnapshot`、`migrationFromVersion`。
5. 迁移前快照保留在 `.startnight/`，供人工诊断和修复。

这一设计保证：**晚版本迁移失败时，数据库回到迁移前的完整状态**，不会留下“部分新表 + 旧版本号”的半迁移库。

## 8. API / CLI

HTTP：

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/backup` | body: `{ root, outputDir? }`；默认 `~/StartNight Backups/<项目>-<时间>` |
| GET | `/api/backup/verify?dir=<备份目录>` | 校验，不修改 |
| POST | `/api/backup/restore` | body: `{ backupDir, targetRoot, force? }` |

恢复接口拒绝对当前服务已打开的项目根执行覆盖（HTTP 409），避免替换活动连接下的数据库。

CLI：

```bash
node src/cli.js backup [项目目录] [--output 备份目录]
node src/cli.js backup-verify <备份目录>
node src/cli.js restore <备份目录> <目标目录> [--force]
```

## 9. 测试与证据

自动化测试：

- `tests/backup.test.mjs`
  - 创建 → 校验 → 恢复到新目录；规则、Memory、Run、Job、ToolCall、Citation、Agent、Vector 计数一致。
  - 备份源文件与 Provider 配置不进入备份。
  - 篡改 rules 后校验与恢复均拒绝。
  - 恢复失败（坏备份）回滚旧 `.startnight`，不留暂存目录。
  - 迁移失败自动回滚到迁移前快照，原数据可读。
- `tests/backup-api.test.mjs`
  - API 创建/校验/恢复；拒绝覆盖使用中的项目。

真实环境证据（R1.1-A）另行记录到仓库外证据目录，包含：

- 命令、时间、项目规模、备份前后计数、SHA-256；
- 恢复到新目录后打开项目、查询一条记忆与引用；
- 故意篡改后的拒绝记录；
- 迁移失败回滚日志与快照路径。

## 10. 已知限制

- 备份未加密；依赖磁盘/目录权限保护。加密备份不在 v0.1 范围。
- 不包含源文件，不能单独作为“项目全量搬家”包；跨设备全量搬家用同步/导出机制。
- 无自动定时备份与保留策略；由用户或外部脚本触发。
- 备份耗时与磁盘占用约等于数据库大小；超大库需确保目标盘空间。
- 不做跨 schema 版本的降级恢复；恢复后只向前迁移。
