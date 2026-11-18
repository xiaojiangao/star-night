# P2 G3 R6 补强专项报告 — Receipt 身份编码

> 日期：2026-11-19
> 阶段：G3 / R6 补强
> 授权：R6 补强有条件批准（2026-11-19，一次性执行）
> 状态：**R6 补强 PASS / CLOSED（2026-11-19）；验收记录见 `docs/P2_G3_R6_ACCEPTANCE_RECORD.md`；R7 / R8 未授权；G3 整体未完成**
> 边界：只验证 test-only Mock Transaction 的 receipt 身份编码；不验证真实 SQLite/WAL/锁/崩溃。

## 1. 结论摘要

| 项 | 结果 |
|---|---|
| P2-R-05 | 1/1 PASS，独立 receipt |
| C-56 回归 | PASS（断言未修改） |
| 记录器自测 | 17/17 PASS |
| G3_DRYRUN 补强批次 | 1 case / 1 receipt，`VALID`，0 errors |
| `batch_result` / `evidence_directory` fsync | true / true |
| runner 实际退出码 | 0 |
| `npm test` | 622/622 |
| `test:docs` | 21/21 |
| `arch:lint` | PASS |

首轮批次保留且未被改写：

```text
p2-g3_dryrun-2026-11-18T16-10-39-552Z-527e6a   # 首轮，验收未通过，不计入
```

## 2. 补强批次身份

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

## 3. 缺陷与修复

首轮缺陷：

```js
function receiptFingerprint(receipts) {
  return receipts
    .map((receipt) => `${receipt.receiptId}:${receipt.toolCallId}`)
    .sort()
    .join('|');
}
```

冒号与竖线拼接可构造碰撞：

```text
{a:b, c} 与 {a, b:c} 都编码为 a:b:c
```

补强后：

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

字段边界由 JSON 字符串编码保证；排序保证集合顺序无关；不修改事务模型、状态转换、C-56 或 R5。

## 4. 七类断言结果

| 场景 | 预期 | 结果 |
|---|---|---|
| 原 receipt 集合重复提交 | `duplicate: true` | PASS |
| 同 batch、不同 receiptId | `identity_conflict` | PASS |
| 同 batch、不同 toolCallId，receiptId 相同 | `receipt_rebound` | PASS |
| 同 batch、不同 toolCallId，receiptId 也不同 | `identity_conflict` | PASS |
| 冒号碰撞 `a:b/c` vs `a/b:c` | `identity_conflict`，不得 duplicate | PASS |
| 含竖线字段的不同集合 | 不得误判 duplicate | PASS |
| 同一事务内重复 receiptId | `invalid_staging` | PASS |

补充说明：`receipt_rebound` 与 `identity_conflict` 均为拒绝；保留 `receipt_rebound` 作为更具体的冲突原因。

## 5. 原有事务行为回归

以下 R6 首轮已通过的行为保持不变：

- 正常提交同时可见 N 个 ToolCall、N 个 receipt 与 `toolcalls_persisted`；
- `insert:2` / `mark_persisted` / `commit` 失败时快照逐字段不变；
- 成功提交后 `rollback()` 不删除已提交记录；
- receipt 查询、跨 batch 冲突、重复提交等保持原语义；
- C-56 原断言未修改且回归 PASS。

## 6. 结果语义

```text
case_id: P2-R-05
observed_test_outcome: PASS
result: BLOCKED
verification_status: NOT_VERIFIED
claim_scope: mock_behavior
mock_state_model: TurnState response_persisted -> toolcalls_persisted in-memory model
mock_transaction_model: explicit begin/insert/mark/commit/rollback/snapshot reference transaction model
formal_acceptance: false
```

## 7. 证据与核算

原生文件系统（WSL2 ext4）：

```text
/root/p2-evidence/p2-g3-r6-dryrun-linux-20261118T162115Z/
```

交付副本：

```text
artifacts/p2-g3-r6-dryrun-linux-20261118T162115Z/
```

目录包含：`preflight.json`、`cases.jsonl`、`recording-receipts.jsonl`、`batch-result.json`、`batch-execution.log`、`environment-evidence.json`、`test-files-manifest-start.json`、`test-files-manifest-end.json`、`evidence-reconciliation.json`、`recorder-self-test.log`、`remediation-run.log`、`hashes.sha256`、`exit-code.txt`、`SHA256SUMS.txt`。

交付副本已按 `SHA256SUMS.txt` 逐文件复核，全部匹配。

本轮修改文件内容身份：

```text
harness.mjs            sha256:4c5a2d4f3d3fd569d1b8b7e898c12258e5b5bd60a82c47a670be01bc4694cf04
remediation.test.mjs   sha256:edc2eb6520dcab8bd24a9fef600d285af2e6c5721019f1791504dc6de74c7e1a
```

未修改文件保持原哈希：

```text
preflight.mjs          sha256:f7f49bcd2499ae223877596d71e704733e576f140590fef16d2c0900392c3e0b
verify-evidence.mjs    sha256:04d0a3c782f5e1bb99351edcd2b3e93ffb03dcf5bb416e96fe5396511b74d448
run-remediation.mjs    sha256:b63ec588cf34207226fc9e2c7cc4136da8e70a2478ece7cd4ce55459e41e20c1
contract.test.mjs      sha256:a26c6d664ade6b786f2530b6b8b41f022732c7442d2e2f51f16b66c383e93c30
case-metadata.mjs      sha256:8bbf860790ccb8818a2f86a1170d8719c3bcdb568a7a0755fac3168073e7b0a2
```

## 8. 边界与未验证项

- 只验证 test-only Mock Transaction 的 receipt 身份编码；
- 不验证真实 SQLite、WAL、锁竞争、进程崩溃或断电恢复；
- 不提供 dispatch/settlement 计数器，不声称“不重复派发”已验证；
- 不验证 R7 / R8；
- 首轮批次保留，不改写为 PASS；
- R6 补强 PASS 不自动完成 G3 整体验收。

## 9. 复现

```bash
wsl -d Ubuntu -e bash -lc 'cd "/mnt/d/AI workspace/startnight" && node tests/p2-contract/run-remediation.mjs --evidence-dir "$HOME/p2-evidence/<dir>" --purpose G3_DRYRUN --test-name-pattern "P2-R-05"'
node --no-warnings --test --test-concurrency=1 tests/p2-contract/evidence.test.mjs
npm test
npm run test:docs
npm run arch:lint
```

## 10. 一句话

**R6 补强已将 receipt 身份判定改为结构化 JSON 元组编码，消除冒号/竖线碰撞；七类断言全部通过，原有事务行为与 C-56 不回退；补强批次 1/1 VALID、fsync 完整、退出码 0；真实 DB/WAL/崩溃与 R7/R8 仍未验证。**
