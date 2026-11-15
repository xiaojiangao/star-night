# M5 Batch C2.1 Schema 报告（执行意图与 Receipt 关联）

> 日期：2026-11-16  
> 状态：**C2.1 Schema 已完成；C2.2–C2.4 未实现**。  
> 基线：C1 双授权 + 事务边界 `bca3545`。  
> 边界：本批不接 Apply/Save Handler，不修改 DocumentService 写入顺序，不实现 recoverPending，不进入 M5.3。

### C2.1 评审确认（2026-11-16）

1. **新事务直接 INSERT `applied`**
   - 当前迁移 35 的初始状态触发器仍允许 `applied`，这是为历史/兼容导入保留的宽松约束。
   - C2.2 的 Apply 业务路径必须只先写 `preparing`，再由工作副本写入成功推进到 `applied`。
   - C2.2 实施后，服务层拒绝新 Apply 直接写 `applied`；数据库初始触发器暂不收紧，避免历史导入/恢复被误伤。

2. **Receipt `transaction_id` 外键**
   - 迁移 35 只增加列/部分唯一索引，**没有**新增 FK；SQLite `ALTER TABLE ADD COLUMN` 不能直接补外键，重建表风险高。
   - 历史 `NULL` 合法；C2.3 必须由业务事务验证 `transaction_id` 指向真实 EditTransaction。
   - 部分唯一索引只保证成功 Receipt 数量，不证明文件已保存。

3. **Approval / ToolCall / Transaction 关联**
   - 当前是应用层关联，不是完整数据库外键链。
   - C2.2/C2.3 必须在同一数据库事务中创建/确认 ToolCall、消费 Approval、创建/推进 Transaction，并校验 project/proposal/transaction 归属。
   - 不能只依赖写入时碰巧填入相同 ID；恢复时必须重新核对 `apply_tool_call_id` / `save_tool_call_id` 与 Approval.used_call_id。

4. **`save_approval_id` / `save_tool_call_id` 的语义**
   - 单值字段只表示**当前或最近一次** Save 尝试，不是完整历史。
   - 多次 Save 尝试的完整历史由多条 `execution_approvals` 及其 `used_call_id` 保留；C2.3 必须据此对账。
   - 不允许把旧已消费 Approval 重放给新尝试。

5. **`saving → verified` / `save_failed → verified`**
   - 状态触发器只检查状态转换，不检查磁盘、文件身份、Version 或 Receipt。
   - 这些恢复转换必须由 Recovery Service 在确认文件 hash/身份、源版本和证据后发起。
   - `save_failed → verified` 必须重新 Verify，并使用新的 Save Approval；旧 Approval 已消费，不能复用。

---

## 1. Schema 变更

迁移版本：**35**

### `edit_transactions` 新增字段

| 字段 | 用途 |
|---|---|
| `apply_tool_call_id` | 与 Apply ToolCall 关联 |
| `save_tool_call_id` | 与 Save ToolCall 关联 |
| `target_path` | Save Intent 的目标文件路径快照 |
| `save_intent_created_at` | Save Intent 持久化时间 |

已有字段复用：

| 事实 | 复用字段 |
|---|---|
| transactionId | `id` |
| proposalId | `proposal_id` |
| Apply Approval | `apply_approval_id` |
| Save Approval | `save_approval_id` |
| expectedVersionId | `base_version_id` |
| baseContentHash | `base_content_hash` |
| targetContentHash | `working_content_hash` |
| workingPath | `working_snapshot_path` |
| Apply Intent 时间 | `created_at` |

### `document_save_receipts` 新增字段

```text
transaction_id TEXT
```

历史 Receipt 允许为 `NULL`；新建 EditTransaction 的 Save Receipt 必须关联 transactionId（C2.3 接入）。

### 成功 Receipt 部分唯一索引

```sql
CREATE UNIQUE INDEX idx_save_receipt_transaction_success
ON document_save_receipts(transaction_id)
WHERE transaction_id IS NOT NULL AND status = 'saved';
```

效果：

- 一个 transaction 最多一个成功 Receipt；
- 失败尝试可多条；
- 历史 NULL Receipt 不受影响。

---

## 2. EditTransaction 状态机

```text
preparing
  ├─→ applied ─→ verified ─→ saving ─→ saved
  │       │          │          │
  │       ├→ verify_failed     ├→ save_failed ─→ recovery_required
  │       ├→ failed            ├→ verified（磁盘仍为 base，可重试）
  │       └→ recovery_required └→ saved（Version + Receipt 一致）
  ├→ failed
  └→ recovery_required
```

允许的恢复转移：

- `saving → verified`（磁盘仍是 base，安全重试前重新核验）
- `save_failed → verified`
- `saving/save_failed → saved`（必须有 Version + Receipt）
- `preparing/applied/verified/saving/save_failed → recovery_required`

禁止：

- `preparing → saved` 跳级；
- `saved → *` 重新打开；
- 未知状态；
- 无 Version/Receipt 证据自动补成功。

实现方式：迁移 35 的 `edit_transactions_status_insert/update` 触发器。

---

## 3. 字段与事务关联

```text
execution_approvals
  id ── used_call_id ───────────────┐
  apply_approval_id ──┐             │
  save_approval_id ──┐│             │
                     ││             │
edit_transactions    ││             │
  id ◀───────────────┘│             │
  apply_tool_call_id ─┼─────────────┘
  save_tool_call_id ──┘
  proposal_id
  base_version_id
  base_content_hash
  target_path
  working_content_hash
  working_snapshot_path
  save_intent_created_at

document_save_receipts
  transaction_id ─────→ edit_transactions.id
  version_id ─────────→ document_versions.id
  content_hash
  status='saved'（部分唯一）
```

---

## 4. 迁移兼容性

- 空数据库：迁移 1–35 顺序应用。
- 旧数据库：`ensureColumn` 补齐 C2.1 字段；新增索引/触发器。
- 历史 Receipt：`transaction_id IS NULL`，部分唯一索引不覆盖。
- 迁移重复执行：`schema_migrations` 版本保护；第二次打开不会重复应用 35。
- 触发器只约束新写入/状态更新，不改写历史行。

---

## 5. 测试证据

`tests/c2-schema.test.mjs`：

- Schema 35 字段、索引、触发器存在；重复打开版本 35 只应用一次。
- 历史 Receipt `NULL` 兼容。
- 同一 transaction 第二条成功 Receipt 被 UNIQUE 拒绝。
- 同一 transaction 多条失败 Receipt 允许。
- `preparing → applied → verified → saving → saved` 合法。
- `preparing → saved`、`saved → saving`、未知状态拒绝。
- 模拟旧库 34 → 35：删除新字段/索引/触发器/版本行后重新打开，字段与约束恢复。

运行结果：

- `npm run test:c2-schema`：**4/4 PASS**
- `npm test`：**333/333 PASS**
- `npm run test:docs`：**21/21 PASS**
- `npm run arch:lint`：**PASS**

---

## 6. 未实现与风险

- C2.2：Apply Intent、Approval 消费与 `preparing` 原子关联、孤儿恢复。
- C2.3：Save Intent、Save Approval 消费与 `saving` 原子关联、Receipt 写入、重复请求语义。
- C2.4：`recoverPending()`、启动接入、子进程强杀/数据库重开测试。
- `target_path`、`apply_tool_call_id`、`save_tool_call_id` 目前只是 Schema 字段，尚未由 Handler 写入。
- `document_save_receipts.transaction_id` 尚未由 DocumentService 写入。
- 成功 Receipt 唯一索引只保证数据库约束，不证明真实文件已保存。
- 迁移触发器只约束状态字符串/转换，不代表业务执行已完成。
