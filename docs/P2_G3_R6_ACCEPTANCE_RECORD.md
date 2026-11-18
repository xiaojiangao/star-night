# P2 G3 R6 正式验收记录

> 日期：2026-11-19
> 阶段：G3 / R6 — Mock Transaction 原子提交（含 Receipt 身份编码补强）
> 决定：**R6 PASS / CLOSED**
> 适用范围：仅限 test-only Mock Transaction 的 Receipt 身份编码、事务原子性模拟、失败回滚与重复提交识别
> 依据：
> - `docs/P2_MOCK_VALIDATION_REMEDIATION_PLAN.md` §9
> - `docs/P2_MOCK_VALIDATION_G3_R6_AUTHORIZATION_APPLICATION.md`
> - `docs/P2_MOCK_VALIDATION_G3_R6_SUPPLEMENT_AUTHORIZATION_APPLICATION.md`
> - `docs/validation/P2_G3_R6_SUPPLEMENT_REPORT.md`
> - 补强批次原始证据

## 1. 验收结论

| 验收项 | 结论 |
|---|---|
| `receiptFingerprint()` 结构化编码 | PASS |
| 原 Receipt 集合重复提交 | PASS（`duplicate: true`） |
| 同 Batch、不同 ReceiptId | PASS（`identity_conflict`） |
| 相同 ReceiptId、不同 ToolCallId | PASS（`receipt_rebound`） |
| 不同 ReceiptId、不同 ToolCallId | PASS（`identity_conflict`） |
| 冒号碰撞 | PASS（`identity_conflict`，不得 duplicate） |
| 竖线字段碰撞 | PASS（不误判 duplicate） |
| 事务内重复 ReceiptId | PASS（`invalid_staging`） |
| 原有事务行为 | PASS（成功提交、失败回滚、rollback、重复提交） |
| C-56 原断言 | PASS（未修改） |
| 证据批次 / fsync / reconciliation / 退出码 | PASS |
| 全量回归 / 文档测试 / 架构检查 | PASS |

**R6 正式结论：PASS / CLOSED（2026-11-19）。**

## 2. 首轮失败与补强

首轮批次验收未通过：

```text
run_id: p2-g3_dryrun-2026-11-18T16-10-39-552Z-527e6a
status: 首轮执行，验收未通过，不计入 R6 正式验收
```

首轮缺陷：`receiptFingerprint()` 使用 `:` / `|` 拼接，可构造碰撞，把不同 receipt 集合误判为同一批次重复请求。

补强修复：

```js
function receiptFingerprint(receipts) {
  return JSON.stringify(
    receipts
      .map(({ receiptId, toolCallId }) => [receiptId, toolCallId])
      .sort((left, right) => {
        const leftKey = JSON.stringify(left);
        const rightKey = JSON.stringify(right);
        return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
      }),
  );
}
```

- 字段边界由 JSON 字符串编码保证；
- 排序保证集合顺序无关；
- 未修改事务提交、回滚、staging、C-56 或 R5。

## 3. 补强批次身份与证据索引

```text
run_id: p2-g3_dryrun-2026-11-18T16-21-16-108Z-29c49f
run_purpose: G3_DRYRUN
formal_acceptance: false
test_commit: 3f5d8f6a70892710104a236c2022a5d6ff014059
git_dirty: true
test_files_manifest_sha256: sha256:70df994887d80e2d2df6433ae838aa8d7a03b4329a847ee66dc9b0ce892bda50
design_sha256: sha256:4c63d783ea9393e01a8a0fec155ecd4adba650c17c135ac92d4caec2fa2d407e
cases: 1 / receipts: 1
receipt_root_sha256: sha256:6ba804448bb5ec75e0182742e6c25f0ce6cc8da856678cd52224ee9b6f11a759
environment_evidence_sha256: sha256:f181e8cc45aee04c870d04af2925cc1d540e95871622e9807eab6da2c6a20add
fsync_evidence: batch_result=true, evidence_directory=true
runner_exit_code: 0
reconciliation: VALID
```

证据路径：

```text
原生:
/root/p2-evidence/p2-g3-r6-dryrun-linux-20261118T162115Z/

交付副本:
artifacts/p2-g3-r6-dryrun-linux-20261118T162115Z/
```

P2-R-05 语义：

```text
observed_test_outcome: PASS
result: BLOCKED
verification_status: NOT_VERIFIED
claim_scope: mock_behavior
mock_state_model: TurnState response_persisted -> toolcalls_persisted in-memory model
mock_transaction_model: explicit begin/insert/mark/commit/rollback/snapshot reference transaction model
formal_acceptance: false
```

## 4. 验收边界

本次验收确认：

1. R6 的 test-only Mock Transaction 整改完成；
2. Receipt 身份编码使用无歧义结构化编码；
3. 七类身份/事务断言 7/7 PASS；
4. 原子提交、失败回滚、rollback、重复提交识别、C-56 回归保持通过；
5. 首轮失败批次保留、未被覆盖；
6. **不**证明真实 SQLite、WAL、数据库锁竞争、进程崩溃恢复或断电恢复；
7. **不**证明生产环境“不重复派发”保证；R6 不提供 dispatch / settlement 计数器；
8. R6 PASS 不自动授权 R7 / R8 或 G3 整体验收。

## 5. 门禁状态

| 工作项 | 状态 |
|---|---|
| P1 / P2 设计冻结 | CLOSED |
| G1 / G2 | PASS / CLOSED |
| R4 | PASS / CLOSED |
| R5 | PASS / CLOSED |
| R6 | **PASS / CLOSED** |
| R6 首轮失败批次 | 保留归档，不计入验收 |
| R7 / R8 | 未授权 |
| G3 整体 | 尚未完成 |
| Commit / Tag / Push | 未授权、未执行 |
| 真实 Provider | 未接入 |

## 6. 验收签署

| 项 | 值 |
|---|---|
| 验收结论 | R6 PASS / CLOSED |
| 验收范围 | R6 — Mock Transaction 原子提交与 Receipt 身份编码，test-only |
| 验收决定方 | 项目负责人（本阶段批准人） |
| 验收日期 | 2026-11-19 |
| reviewer | 项目负责人 |
| review_status | `ACCEPTED` |
| 执行者 | `root`（证据批次 executor） |
| 证据状态 | 补强批次 `VALID`；首轮批次保留 |

## 7. 一句话

**R6 的 test-only Mock Transaction 与 Receipt 身份编码已通过补强验收并关闭；首轮失败记录保留，真实 DB/WAL/崩溃与 R7/R8 仍未验证。**
