# P2 G3 R6 专项报告 — Mock Transaction 原子提交

> 日期：2026-11-19
> 阶段：G3 / R6
> 授权：R6 单项有条件批准（2026-11-19）
> 状态：**R6 首轮未通过（保留）；补强 PASS / CLOSED（2026-11-19）；见 `docs/P2_G3_R6_ACCEPTANCE_RECORD.md`；R7 / R8 未授权；G3 整体未完成**
> 边界：只验证 test-only Mock Transaction；不验证真实 SQLite、WAL、锁竞争、进程崩溃或断电恢复。

## 0. 验收状态（2026-11-19）

- R6 首轮验收**未通过**：`receiptFingerprint()` 使用 `:` / `|` 拼接，可构造碰撞，导致不同 receipt 集合可能被误判为 duplicate。
- 首轮批次 `p2-g3_dryrun-2026-11-18T16-10-39-552Z-527e6a` 原样保留，不计入 R6 验收。
- 补强申请：`docs/P2_MOCK_VALIDATION_G3_R6_SUPPLEMENT_AUTHORIZATION_APPLICATION.md`。
- 补强批次已完成：`p2-g3_dryrun-2026-11-18T16-21-16-108Z-29c49f`，1/1 VALID，待独立验收。
- 补强报告：`docs/validation/P2_G3_R6_SUPPLEMENT_REPORT.md`。
- 首轮批次未修改、未覆盖。

## 1. 结论摘要

| 项 | 结果 |
|---|---|
| P2-R-05 | 1/1 PASS，独立 receipt |
| C-56 回归 | PASS（断言未修改） |
| 记录器自测 | 17/17 PASS |
| G3_DRYRUN 批次 | 1 case / 1 receipt，`VALID`，0 errors |
| `batch_result` / `evidence_directory` fsync | true / true |
| runner 实际退出码 | 0 |
| `npm test` | 622/622 |
| `test:docs` | 21/21 |
| `arch:lint` | PASS |

明确不成立的结论：

- 不代表真实 SQLite 事务、WAL、锁竞争、进程崩溃或断电恢复已验证；
- 不声称“不重复派发”已验证；
- 不代表 R7 / R8 或 G3 整体完成。

## 2. 批次身份

```text
run_id: p2-g3_dryrun-2026-11-18T16-10-39-552Z-527e6a
run_purpose: G3_DRYRUN
formal_acceptance: false
test_commit: 3f5d8f6a70892710104a236c2022a5d6ff014059
git_dirty: true
test_files_manifest_sha256: sha256:0b4f6090db45a57aef755adc2449d245da9ff9cb6cce31c27248d5a44c11dfad
design_sha256: sha256:4c63d783ea9393e01a8a0fec155ecd4adba650c17c135ac92d4caec2fa2d407e
cases: 1 / receipts: 1
receipt_root_sha256: sha256:8419a3fbe297e0e410156d23638854a5820bdac517c8a38cf3c315113e8c73d2
environment_evidence_sha256: sha256:f181e8cc45aee04c870d04af2925cc1d540e95871622e9807eab6da2c6a20add
fsync_evidence: batch_result=true, evidence_directory=true
runner_exit_code: 0
reconciliation: VALID
```

## 3. 改动文件

| 文件 | 改动 |
|---|---|
| `tests/p2-contract/harness.mjs` | 新增 `MockTransactionStore`：begin/insert/mark/commit/rollback/snapshot/hasReceipt、失败注入、batch/receipt 身份判重 |
| `tests/p2-contract/remediation.test.mjs` | 新增 P2-R-05 |
| `docs/validation/P2_G3_R6_REPORT.md` | 本报告 |
| `docs/P2_MOCK_VALIDATION_G3_R6_AUTHORIZATION_APPLICATION.md` | 写入 R6 批准与执行记录 |

未修改：`preflight.mjs`、`verify-evidence.mjs`、`run-remediation.mjs`、`contract.test.mjs`、`case-metadata.mjs`、P1/P2 冻结设计、`src/`、R4/R5 已验收实现与证据。

## 4. 三个事务语义约束落实

### 4.1 原子性边界

- `begin()` 只创建暂存事务；
- `insertToolCall()` / `markToolCallsPersisted()` 只写入暂存区；
- `commit()` 在全部校验通过后构建新的 committed 对象并一次性替换；
- 任一失败点都不修改 `committed`；
- `rollback()` 只清空暂存事务，不删除已提交记录；
- 每种失败点保存 `snapshot_before_begin`，并与失败后快照逐字段比较。

### 4.2 receipt / batch 幂等身份

判重条件固定为 `batchId` + 完整 receipt 集合（receiptId 与 toolCallId 绑定）：

- 同一 `batchId`、同一集合 → `duplicate:true`，不修改快照；
- 同一 `batchId`、不同集合 → `identity_conflict`；
- 既有 receipt 重新绑定到不同 ToolCall → `receipt_rebound`；
- 已提交后提交不同 `batchId` → `batch_conflict`；
- duplicate 不增加 ToolCall 数、receipt 数或状态变化。

### 4.3 证明范围收窄

- Mock 事务不提供 dispatch / settlement 计数器；
- 本次只声明“重复提交不产生第二套持久化记录、不重复结算事务状态”；
- 不声称“不重复派发”已验证；
- 报告中明确该限制。

## 5. P2-R-05 子场景

| 子场景 | 结果 |
|---|---|
| 正常提交：3 个 ToolCall + 3 个 receipt + `toolcalls_persisted` 同时可见 | PASS |
| `insert:2` 失败：`{ ok:false, stage:'insert:2', rolledBack:true }`，快照不变 | PASS |
| `mark_persisted` 失败：快照不变 | PASS |
| `commit` 失败：committed 快照逐字段不变 | PASS |
| 提交后 receipt 查询：已知 true，未知 false | PASS |
| 重复提交：同 batch + 同 receipt 集合 → `duplicate:true`，快照不变 | PASS |
| 同 batch、不同 receipt 集合 → `identity_conflict`，快照不变 | PASS |
| receipt 重绑定到不同 ToolCall → `receipt_rebound`，快照不变 | PASS |
| 不同 batch → `batch_conflict`，快照不变 | PASS |
| 成功提交后 `rollback()` → 已提交记录不变 | PASS |

事务失败结果包含 `failureKind:'transaction'`，不包含 `recording_status`；记录器失败仍由 `evidence.test.mjs` 17 项独立覆盖，二者在报告中分列。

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

P2-R-05 不计入原 56 项 P2-C 统计，也不改变 C-56 的状态。

## 7. 证据与核算

原生文件系统（WSL2 ext4）：

```text
/root/p2-evidence/p2-g3-r6-dryrun-linux-20261118T161038Z/
```

交付副本：

```text
artifacts/p2-g3-r6-dryrun-linux-20261118T161038Z/
```

目录包含：`preflight.json`、`cases.jsonl`、`recording-receipts.jsonl`、`batch-result.json`、`batch-execution.log`、`environment-evidence.json`、`test-files-manifest-start.json`、`test-files-manifest-end.json`、`evidence-reconciliation.json`、`recorder-self-test.log`、`remediation-run.log`、`hashes.sha256`、`exit-code.txt`、`SHA256SUMS.txt`。

交付副本已按 `SHA256SUMS.txt` 逐文件复核，全部匹配。

本轮修改文件内容身份：

```text
harness.mjs            sha256:3d6a8be5b6dab6b12d47353c62a1072c58f9200b7cc123737a28912959998569
remediation.test.mjs   sha256:0edfb2d1da6eaeed0133d27e4656a5bae380c0b356665248cad0cab0e3c6781f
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

- 只验证 test-only Mock Transaction 参考模型；
- 不验证真实 SQLite 事务、WAL、锁竞争、进程崩溃或断电恢复；
- 不提供 dispatch / settlement 计数器，不声称“不重复派发”已验证；
- 不证明生产 Kernel 的持久化实现；
- 不验证 R7 / R8；
- R6 PASS 不自动完成 G3 整体验收；G3 需 R4/R5/R6 全部通过后单独申请整体验收。

## 9. 复现

```bash
wsl -d Ubuntu -e bash -lc 'cd "/mnt/d/AI workspace/startnight" && node tests/p2-contract/run-remediation.mjs --evidence-dir "$HOME/p2-evidence/<dir>" --purpose G3_DRYRUN --test-name-pattern "P2-R-05"'
node --no-warnings --test --test-concurrency=1 tests/p2-contract/evidence.test.mjs
npm test
npm run test:docs
npm run arch:lint
```

## 10. 一句话

**R6 的 test-only Mock Transaction 已证明 ToolCall receipt 与状态在参考事务模型中 all-or-nothing 提交：成功同时可见、insert/mark/commit 失败快照不变、同 batch+receipt 集合去重、不同集合与重绑定被拒绝；证据批次 1/1 VALID、fsync 完整、退出码 0；真实 DB/WAL/崩溃与 R7/R8 仍未验证。**
