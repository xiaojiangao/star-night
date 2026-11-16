# M5 Batch C3.1.4 — 文件级崩溃恢复状态机

> 日期：2026-11-16
> 前置：C3.1.3 冻结
> 范围：只做文件级崩溃恢复。**不包含 Windows 矩阵、多文件、威胁模型扩展。**

## 1. 结论

C3.1.4 已实现：

- `EditService.recoverFile()`：从文件系统证据判断崩溃位置，而不是只看数据库阶段字段。
- 根据 target / displaced / temp / backup 的实际状态选择动作：
  - `resume_pre_placement`：target 仍是 base；只把原事务恢复到可重试状态，不自动重放，也不复用已消费 Approval。
  - `restore_base`：target 缺失、displaced 是 base，恢复 base 后重新验证。
  - `complete_saved`：target 是本次 temp 对象，补齐 Version + Receipt，不重复替换。
  - `recovery_required`：证据冲突、非普通文件、身份无法归属。
- 恢复完成是幂等的：Version 以 transaction_id 唯一，已有 Receipt 时复用；第二次恢复扫描为 0。
- 不删除 displaced / temp / backup；证据保留到事务终态。

## 1.1 三个补充确认

1. **displaced 路径在 rename 前已持久化**：Save Intent 写入确定性的 `.startnight/displaced/<transactionId>/original.bin`；rename 后只补充身份。即使身份尚未落库，恢复也能定位 displaced。
2. **resume_pre_placement 不是新的保存动作**：恢复只把事务回到 `verified`，不调用 `saveWithApproval()`、不消费新 Approval；重试必须重新签发 Save Approval，旧 Approval 不能复用。
3. **Version 与 Receipt 双重幂等**：迁移 41 给 `document_versions.transaction_id` 加唯一索引；`_insertVersion` 发现同事务版本时复用，`completeSaveFromEvidence` 再补齐缺失 Receipt，不会重复建 Version。

## 2. 证据判定

| 崩溃位置 | 文件系统证据 | 动作 |
|---|---|---|
| rename 前 | target 存在且 Hash = base | `resume_pre_placement`，不替换 |
| rename 后、link 前 | target 缺失、displaced = base | `restore_base` → 重新验证 |
| temp 已写入、未 link | target 缺失、displaced = base、temp 存在 | `restore_base`，temp 保留 |
| link 后、unlink temp 前 | target = working、temp 与 target 同对象 | `complete_saved` |
| placement 完成、Receipt 前 | target = working、temp 身份已记录 | `complete_saved` |
| target 内容相同但不是 temp 对象 | Hash = working、identity ≠ temp | `recovery_required` |
| displaced 非普通文件 | lstat 不是普通文件 | `recovery_required`，保留证据 |
| displaced ≠ base | 身份/内容/长度不符 | `recovery_required`，保留证据 |

## 3. 防止的四类错误

1. **重复替换**：恢复只做状态判定与补证，不再次执行 rename/link 替换。
2. **重复 Receipt**：`completeSaveFromEvidence` 先查 transaction_id 的 saved Receipt；已有则复用。
3. **错误认领**：target 内容 Hash 相同不够，必须证明 target 与记录的 temp 对象是同一对象。
4. **证据提前清理**：displaced、temp、backup 在事务终态前不删除。

## 4. 代码变更

| 文件 | 变更 |
|---|---|
| `src/core/edit-service.js` | `recoverFile()`、`_recordPlacementEvidence()`；Save Intent 记录 temp 路径 |
| `src/core/document-service.js` | `completeSaveFromEvidence()`；displaced/temp 证据回调；确定性 temp 路径 |
| `src/core/recovery-service.js` | `saving/save_failed` 走 `recoverFile()` |
| `src/core/db.js` | 迁移 40：temp 路径与身份字段；迁移 41：Version 的 transaction_id 唯一索引 |
| `tests/recovery-file.test.mjs`（新增） | 4 个真实子进程崩溃用例 |
| `tests/recovery-service.test.mjs` | C2.4-03 更新为“补证完成，不重复替换” |
| `tests/helpers/save-crash-child.mjs` | 新增 after-rename / after-temp / after-link 崩溃点 |
| `package.json` | `test:recovery-file` |

## 5. 测试

```text
npm run test:recovery-file   6/6
npm test                     395/395
arch:lint                    PASS
```

覆盖：

- rename 后崩溃：恢复 base，不重复替换。
- temp 已写入但未 link：恢复 base，temp 保留为证据。
- link 后崩溃：依据 temp 身份补齐 Receipt，不重复替换；第二次恢复无动作。
- Hash 相同但不是本事务对象：拒绝认领，`recovery_required`。
- rename 后、身份落库前崩溃：用 Save Intent 的确定性路径定位 displaced。
- Version 已落库、Receipt 缺失：复用原 Version 补齐 Receipt。
- Approval 已消费、rename 未发生：恢复只回到 `verified`，旧 Approval 重放被拒绝。

全部使用真实子进程 SIGKILL + 真实 SQLite + 真实文件系统。

## 6. 已知限制

1. **`recovery_required` 是终态**：状态触发器不允许离开；C3.1.4 只自动处理 `saving` / `save_failed`。需要自动恢复的情况不能先落成 `recovery_required`。
2. **非普通文件仍为人工处理**：目录 / symlink / reparse point 保留 displaced，不自动恢复。
3. **没有自动清理**：displaced、temp、backup 保留；磁盘回收策略未实现。
4. **Windows 矩阵未验证**：目录 fsync、文件占用、ACL、SMB 等留给 C3.1.5。
5. **没有启动自动扫描**：仍由 C3.0 的 `RecoveryService` 在项目打开/手动触发时调用。
6. **威胁模型不变**：不对抗恶意同用户进程抢占内部路径。

## 7. 下一步

C3.1.5：Windows 文件系统矩阵与最终验收。暂不启动。
