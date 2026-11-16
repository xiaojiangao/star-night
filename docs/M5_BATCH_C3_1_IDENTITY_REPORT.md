# M5 Batch C3.1.1 — FileIdentity 采集、绑定与迁移 37

> 日期：2026-11-16
> 前置：C3.1 v4 设计冻结
> 范围：只做文件身份采集、绑定与迁移 37。**不包含备份、替换协议、崩溃恢复。**

## 1. 结论

C3.1.1 已实现：

- `FileIdentity`：路径、文件身份、内容 Hash、业务版本分离。
- 身份方案：`posix-dev-ino` / `win-volume-fileindex` / `hash-only`。
- 提案生成时从**打开的文件句柄**采集 base 身份。
- Review Acceptance 保存并校验 `base_identity_hash`。
- Apply / Save Approval 绑定 `target_identity_hash` 与 `identity_support`。
- 事务与视图携带 base 身份。
- `_assertBaseCurrent` 在路径相同但文件对象不同时报 `FILE_IDENTITY_CHANGED`。
- 迁移 37：身份字段与 `file_save_backups` 表（后者留给 C3.1.2 使用）。

未实现：句柄备份、`content-verified` 证据、rename-away + link 替换、文件级崩溃恢复、Windows 矩阵。这些属于 C3.1.2–C3.1.5。

## 2. 代码变更

| 文件 | 变更 |
|---|---|
| `src/core/file-identity.js`（新增） | 身份采集、身份 Hash、身份比较、row → identity |
| `src/core/db.js` | 迁移 37：身份字段 + `file_save_backups` |
| `src/core/edit-service.js` | 提案采集 base 身份；`_assertBaseCurrent` 身份校验；事务/视图携带身份 |
| `src/core/review-acceptance-service.js` | Acceptance 绑定 `base_identity_hash` / `identity_support` |
| `src/core/execution-approval-service.js` | Apply/Save Approval 绑定 `target_identity_hash` / `identity_support` |
| `tests/file-identity.test.mjs`（新增） | 6 个用例 |
| `package.json` | `test:identity` |

## 3. 身份语义

```ts
type IdentityScheme = 'posix-dev-ino' | 'win-volume-fileindex' | 'hash-only';
```

- 只有 `volumeId + fileId` 可用时才标记 `strong`。
- 否则 `hash-only`：只比较内容 Hash，**不声称同一文件对象**。
- `compareFileIdentity` 返回 `{ match, strong, reason }`：
  - `file-object-changed`：路径同、内容同、对象不同；
  - `content-mismatch`：对象同、内容变；
  - `hash-only-content-match`：降级比较。

## 4. 绑定链

```text
createProposal
  → 打开 target 句柄，fstat + 基础 contentHash
  → edit_proposals.base_identity_*

Review Acceptance
  → 复制 proposal.base_identity_hash
  → assertCurrent 校验 proposal 身份未变

Apply Approval
  → 绑定 proposal.base_identity_hash
  → consume 校验 proposal 身份

Apply Intent
  → edit_transactions.base_identity_*

Save Approval
  → 绑定 transaction.base_identity_hash
  → consume 校验事务身份
```

旧数据（迁移前创建）身份字段为 NULL：校验跳过，不误判，也不冒充强身份。

## 5. 测试

```text
npm run test:identity   6/6
npm test                365/365
arch:lint               PASS
```

用例：

- 身份采集与 Hash 稳定
- hash-only 只比较内容、不声称同一对象
- 提案 / Acceptance / Approval / 事务继承身份
- 同路径、同内容、不同文件对象 → `FILE_IDENTITY_CHANGED`
- 同对象、内容变化 → `EXTERNAL_CHANGE`
- 迁移 37 幂等、字段存在

## 6. 已知限制

1. **Windows 身份依赖 libuv 暴露的 file index**；某些文件系统可能返回 0，降级为 `hash-only`。
2. **`_assertBaseCurrent` 的身份校验发生在读取后**，不是替换协议；C3.1.3 才处理替换竞态。
3. **迁移 37 包含了后续阶段字段**（displaced/result/backup），本阶段只写入 base 字段；这是冻结设计的一部分，不是功能实现。
4. **旧提案身份为空**：跳过身份校验，只做内容校验。
5. 未做 Windows 长路径/junction 专项验证。

## 7. 下一步

C3.1.2：句柄来源备份、`content-verified` 证据等级、采集期间一致性校验。仍不实现替换协议。
