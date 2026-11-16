# M5 Batch C3.1.2 — 句柄来源备份与 content-verified 证据

> 日期：2026-11-16
> 前置：C3.1.1 阶段性通过
> 范围：只做备份来源、一致性、持久化、事务归属。**不包含替换协议、文件级崩溃恢复。**

## 1. 结论

C3.1.2 已实现：

- 备份数据来自**已采集身份的同一文件句柄**，不重新按路径打开。
- 读取前后 `fstat` 比较 size / mtime / ctime / dev / ino；不一致中止。
- 备份内容 Hash 必须等于审批绑定的 `base_content_hash`。
- 备份写入：temp + fsync + `link` 放置 + 回读校验。
- 证据等级固定为 `content-verified`，不称 `snapshot`。
- `file_save_backups` 记录 transaction_id、base 身份、base hash、backup hash、size、evidence、status、failure_reason、created_at、updated_at。
- 备份在**消费 Save Approval 之前**完成；失败不消费审批。
- 重复准备复用同一个 ready 备份；失败尝试保留 failed 记录。
- 事务 `backup_evidence` 标记为 `content-verified`。

未实现：rename-away + no-replace link 替换、文件级崩溃恢复、Windows 矩阵。

## 2. 流程

```text
saveWithApproval(transactionId)
  → 检查事务已验证
  → SaveBackupService.prepare()
       打开 target 句柄
       fstat 前
       身份比较（base identity）
       从同一句柄读取内容
       fstat 后比较
       Hash == base_content_hash
       写 backup temp → fsync
       link temp → final（EEXIST 校验已有备份）
       回读 final 校验 Hash/长度
       写 file_save_backups(status=ready)
       更新 edit_transactions.backup_evidence
  → 消费 Save Approval（SQLite 事务）
  → 后续 Save Intent / 文件操作
```

任何备份失败 → 写 `failed` 记录 → 抛出；Approval 未消费。

## 3. 代码变更

| 文件 | 变更 |
|---|---|
| `src/core/save-backup-service.js`（新增） | 句柄来源备份、一致性、持久化、证据记录 |
| `src/core/edit-service.js` | `saveWithApproval` 在消费审批前调用备份；失败时 abandon |
| `src/core/db.js` | 迁移 38：备份状态/失败原因/base hash/backup hash/updated_at + ready 唯一索引 |
| `tests/save-backup.test.mjs`（新增） | 8 个用例 |
| `package.json` | `test:backup` |

## 4. 测试

```text
npm run test:backup   8/8
```

覆盖：

- 正常生成 `content-verified` 备份，字段与文件一致
- 同内容不同文件对象 → `FILE_IDENTITY_CHANGED`，failed 记录
- 内容变化 → `EXTERNAL_CHANGE`，无 ready 备份
- 读取期间文件变化 → `EXTERNAL_CHANGE`
- 备份回读损坏 → `SAVE_BACKUP_CORRUPT`，不标记 ready
- 重复准备复用同一个 ready 备份
- 备份失败发生在消费 Approval 之前
- 迁移 38 字段与 ready 唯一索引

## 5. 已知限制

1. `content-verified` 只证明备份字节等于审批绑定的内容 Hash；不是文件系统快照，也不证明读取期间文件绝对静止。
2. 备份是本地明文文件（目录 0700、文件 0600）；需要确认同步/导出默认排除 `.startnight/save-backups`。
3. 每次受保护保存都会读取并写一份完整备份，I/O 成本随文件大小增长；大文件策略留给后续。
4. 旧事务没有 base 身份时只做内容校验，不冒充强身份。
5. 备份尚未接入替换协议；C3.1.3 才真正使用它。

## 6. 下一步

C3.1.3：rename-away + no-replace link 替换协议，使用本阶段生成的 `content-verified` 备份。仍不提前做 C3.1.4 的恢复状态机。
