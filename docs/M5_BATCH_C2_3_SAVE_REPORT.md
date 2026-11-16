# M5 Batch C2.3 — Save Intent / Save Approval / Receipt 绑定

> 日期：2026-11-16
> 前置：C2.2 有条件通过（Apply Intent 与 Approval 原子关联）
> 范围：只做 Save。不包含 C2.4 `recoverPending()`、C3 文件身份、C4 多文件、M5.3。

## 1. 结论

C2.3 已实现：

- `EditService.saveWithApproval()`：Save Approval 消费、ToolCall 创建、`saving` Intent 写入在同一个 SQLite 事务。
- 文件写入在事务 COMMIT 之后，只有回读文件 Hash 一致才生成 Version / Receipt。
- `DocumentService.save({ transactionId })` 在业务事务内校验 Transaction 存在、属于当前文档、状态为 `saving`。
- Save Receipt 写入 `transaction_id`，沿用迁移 35 的部分唯一索引。
- Save 幂等：已 `saved` 返回 idempotent；`saving` 返回 inProgress，不重复消费 Approval。
- `recover()` 改为证据优先：文件 Hash 匹配不能单独证明成功，必须有 Transaction + Version + Receipt 三者一致。
- 九个 C2.3 用例，含三个真实子进程 SIGKILL 场景。

未完成：C2.4 启动恢复 / ToolCall 对账；C3 文件身份 / TOCTOU；C4 多文件。

## 2. Save 事务边界

```text
BEGIN IMMEDIATE
  → ToolGateway.beginCall(document.save)
  → ExecutionApprovalService.consume(kind='save')
  → 校验工作副本存在且 Hash 未变
  → 校验目标文件仍等于 base_content_hash（外部修改拒绝）
  → UPDATE edit_transactions
       status = 'saving'
       save_approval_id / save_tool_call_id
       target_path / save_intent_created_at
COMMIT
  → DocumentService.save({ transactionId })
       临时文件 + fsync
       rename 前复核目标 Hash
       原子替换
       回读目标文件并校验 Hash
       DB 事务内校验 EditTransaction 绑定
       INSERT Version
       INSERT Receipt（transaction_id）
  → UPDATE edit_transactions status='saved'
  → ToolCall = succeeded
```

关键事实：

- Approval 消费不代表保存成功。
- `saving` 只是可恢复的执行意图。
- 文件系统与 SQLite 不是跨系统原子事务，必须依赖恢复。
- 成功 Receipt 只能证明“已重新读取并验证”的实际保存结果。

## 3. 代码变更

| 文件 | 变更 |
|---|---|
| `src/core/edit-service.js` | 新增 `saveWithApproval()`、`_markSaveFailure()`；`verify()` 支持 `save_failed` 重验；`recover()` 改为证据优先；验证逻辑抽成 `_verificationFor()` / `_recordVerification()` |
| `src/core/document-service.js` | `save()` 接受 `transactionId`；写入 Receipt 时绑定 `transaction_id`；保存后回读并校验 Hash；测试专用 `hooks`（beforeReplace / afterReplace） |
| `package.json` | 新增 `test:save-intent` |
| `tests/save-intent.test.mjs` | 新增 9 个用例 |
| `tests/helpers/save-crash-child.mjs` | 真实子进程故障脚本（after-intent / before-replace / after-replace） |
| `tests/edit-service.test.mjs` | 旧恢复用例改为“缺少 transaction 绑定 Receipt 时不得声称 saved” |

## 4. 测试

```text
npm run test:save-intent   9/9
```

覆盖：

- C2.3-01 正常 Save：Version + Receipt(transaction_id) + ToolCall succeeded
- C2.3-02 Approval 消费后失败：Approval / ToolCall / Intent 一起回滚
- C2.3-03 Intent COMMIT 后崩溃（同进程钩子）：保留 saving；恢复需重新验证；重试要新 Approval
- C2.3-03R 真实子进程在 Intent COMMIT 后 SIGKILL
- C2.3-04 真实子进程在临时文件写完后、替换前 SIGKILL：原文件不被破坏
- C2.3-05 真实子进程在文件替换后、Receipt 前 SIGKILL：恢复不制造成功证据
- C2.3-06 审批等待期间外部修改：阻止覆盖，不消费 Approval
- C2.3-07/08 重复 Save 幂等：不产生第二个 Version / 成功 Receipt
- C2.3-09 Save Approval 与 transactionId 绑定：跨事务使用被拒绝

三个真实崩溃点均使用独立进程、真实 SQLite 文件与真实文件系统，不使用同进程异常模拟。

## 5. 恢复语义

`recover(transactionId)` 只处理 `saving` / `save_failed`：

| 磁盘状态 | 证据 | 结果 |
|---|---|---|
| 工作副本缺失 / Hash 不符 | — | `recovery_required` |
| 目标 = 工作副本 | Version + 绑定的成功 Receipt 都存在 | `mark_saved` |
| 目标 = 工作副本 | 缺 Version 或 Receipt | `recovery_required`（不补证据） |
| 目标 = 基础版本 | 重新验证通过 | `retry_save`（状态回到 `verified`，重试仍需新 Save Approval） |
| 目标 = 基础版本 | 重新验证失败 | `failed` |
| 其他 | — | `recovery_required` |

## 6. 已知风险（不在 C2.3 解决）

1. **M4 API 仍走旧的 `save()`，不强制 Save Approval。** 受保护路径是 `saveWithApproval()`，尚未接 API/UI。
2. **数据库触发器仍允许直接 `INSERT status='applied'`**（迁移 35 为历史兼容保留）。最终收紧需要单独迁移评审。
3. **跨连接并发 Save 只做了顺序幂等**。SQLite 锁竞争 / busy_timeout 留给 C2.4。
4. **ToolCall 崩溃后可能仍是 `executing`**，需要 C2.4 对账。
5. **文件身份与 TOCTOU 属于 C3**。当前只在 rename 前复核 Hash，没有 inode / fileId 级校验。
6. **`recover()` 不是启动恢复**，需要显式调用；`recoverPending()` 属于 C2.4。

## 7. 工程纪律

- 未修改迁移 35。
- 未实现 C2.4 / C3 / C4 / M5.3。
- 未修改 `tool_calls` 状态机。
- 未把 Mock 或同进程异常当作真实崩溃证据。
