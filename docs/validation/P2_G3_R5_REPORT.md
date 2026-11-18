# P2 G3 R5 专项报告 — CAS 恢复接管

> 日期：2026-11-18
> 阶段：G3 / R5
> 授权：R5 单项有条件批准（2026-11-18），拆分 P2-R-04A / P2-R-04B
> 状态：**R5 首轮未通过（保留）；补强 PASS / CLOSED（2026-11-19）；见 `docs/P2_G3_R5_ACCEPTANCE_RECORD.md`；R6 未授权；G3 整体未完成**
> 边界：只验证 test-only Mock 持久化记录模型与确定性 worker 交错；不验证真实进程、SIGKILL、SQLite 并发/锁或跨进程恢复。

## 0. 验收状态（2026-11-18）

- R5 首轮验收**未通过**：`MockWorker.hasGrant()` 只检查普通对象字段，未验证 grant 由 CAS 签发、未绑定 worker 对象身份、未处理消费/撤销。
- 首轮批次 `p2-g3_dryrun-2026-11-18T15-34-43-988Z-890569` 原样保留，不计入 R5 验收。
- 补强申请：`docs/P2_MOCK_VALIDATION_G3_R5_SUPPLEMENT_AUTHORIZATION_APPLICATION.md`。
- 补强批次已完成：`p2-g3_dryrun-2026-11-18T15-57-22-677Z-ad0d2a`，2/2 VALID，待独立验收。
- 补强报告：`docs/validation/P2_G3_R5_SUPPLEMENT_REPORT.md`。
- 首轮批次未修改、未覆盖。

## 1. 结论摘要

| 项 | 结果 |
|---|---|
| P2-R-04A（prepared 接管） | 1/1 PASS，独立 receipt |
| P2-R-04B（requested 反例） | 1/1 PASS，独立 receipt |
| C-53 回归 | PASS（断言未修改） |
| C-54 回归 | PASS（断言未修改） |
| 记录器自测 | 17/17 PASS |
| G3_DRYRUN 批次 | 2 cases / 2 receipts，`VALID`，0 errors |
| `batch_result` / `evidence_directory` fsync | true / true |
| runner 实际退出码 | 0 |
| `npm test` | 622/622 |
| `test:docs` | 21/21 |
| `arch:lint` | PASS |

明确不成立的结论：

- 不代表真实线程竞争、真实进程并发、SQLite 原子性或跨进程锁已验证；
- 不代表真实 SIGKILL 或真实进程退出已验证；
- 不代表 R6 Mock Transaction 已验证；
- 不代表 G3 整体完成。

## 2. 批次身份

```text
run_id: p2-g3_dryrun-2026-11-18T15-34-43-988Z-890569
run_purpose: G3_DRYRUN
formal_acceptance: false
test_commit: 3f5d8f6a70892710104a236c2022a5d6ff014059
git_dirty: true
test_files_manifest_sha256: sha256:cb778017dad3710d2e513d7556038feaf23d9bad158f6ab0278cee3a64d18b01
design_sha256: sha256:4c63d783ea9393e01a8a0fec155ecd4adba650c17c135ac92d4caec2fa2d407e
cases: 2 / receipts: 2
receipt_root_sha256: sha256:35be375f99649dc2319f8dbb8c939909410eb4ff3349566bd365cacc1b263d12
environment_evidence_sha256: sha256:f181e8cc45aee04c870d04af2925cc1d540e95871622e9807eab6da2c6a20add
fsync_evidence: batch_result=true, evidence_directory=true
runner_exit_code: 0
reconciliation: VALID
```

`test_commit` 仅表示测试执行时的 Git HEAD 基线；`git_dirty=true` 表示执行时存在未提交变更；实际测试文件身份以 `test_files_manifest_sha256` 为准。

## 3. 改动文件

| 文件 | 改动 |
|---|---|
| `tests/p2-contract/harness.mjs` | 新增 `MockWorker`、`MockTurnRecordStore`、`recoveryDecision`；CAS 版本语义、允许转换与一次性发送授权 |
| `tests/p2-contract/remediation.test.mjs` | 新增 P2-R-04A / P2-R-04B |
| `tests/p2-contract/run-remediation.mjs` | 增加可选 `--test-name-pattern`，用于同一批次只记录 R5 两个 case |
| `docs/validation/P2_G3_R5_REPORT.md` | 本报告 |
| `docs/P2_MOCK_VALIDATION_G3_R5_AUTHORIZATION_APPLICATION.md` | 写入 R5 批准、Case 拆分与执行记录 |

未修改：`preflight.mjs`、`verify-evidence.mjs`、`contract.test.mjs`、`case-metadata.mjs`、P1/P2 冻结设计、`src/`、R4 已验收代码语义、G1/G2 证据。

## 4. 参考模型

### 4.1 记录与 CAS

```text
record:
  recordId
  state: prepared / requested / unknown
  requestId
  turnId
  generation
  version
  lastWorker

compareAndSet({
  expectedVersion,
  expectedState,
  nextState,
  worker,
  identity
})
```

- 只有 `expectedVersion` 与 `expectedState` 同时匹配才推进；
- `identity` 必须与原记录的 `requestId` / `turnId` 一致；
- 只允许 `prepared → requested` 与 `requested → unknown`；
- 成功时 `version + 1`，只写一次；
- 失败返回 `{ won: false, reason, grant: null }`；
- 只有 `prepared → requested` 胜出时返回一次性 `grant`。

### 4.2 worker 与发送资格

`MockWorker` 记录：

```text
sendCalls
claimCalls
handlerCalls
usedRequestId
usedTurnId
```

发送资格绑定 `grant.workerId` 与原身份；`send()` 最多消费一次；`claim()` / `handle()` 也要求 grant 属于该 worker。失败竞争者没有 grant，因此这些计数保持 0。

### 4.3 恢复决策

```text
prepared  -> { action: 'can_cas', retry: false }
requested -> { action: 'unknown', reason: 'requested_without_send_proof', retry: false }
unknown   -> { action: 'unknown', reason: 'safe_stop', retry: false }
```

`unknown` 是安全停止状态，不重试、不生成新身份。

## 5. P2-R-04A：prepared 接管

关键断言：

1. 初始记录 `state=prepared`、`version=7`；
2. worker-A 读取后退出（不执行 CAS），记录仍为 `prepared`；
3. R1、R2 读取相同 `version=7`、`state=prepared`；
4. R1 CAS 成功 → `requested`、`version=8`；
5. R2 CAS 失败 → `version_mismatch`，`grant=null`；
6. 只有一次写入记录；
7. 胜出者使用原 `request_id` / `turn_id`；
8. 胜出者 `send` 成功一次，第二次 `send` 失败，`sendCalls=1`；
9. 失败者 `sendCalls=0`、`claimCalls=0`、`handlerCalls=0`，`usedRequestId` / `usedTurnId` 为 null；
10. 失败者重新读取后再次 CAS → `invalid_transition`；
11. 失败者使用新身份 CAS → `identity_mismatch`；
12. 记录最终 `state=requested`、`version=8`、身份不变。

## 6. P2-R-04B：requested 反例

关键断言：

1. worker-A CAS `prepared → requested` 成功后退出，未发送；
2. 记录 `state=requested`、`version=8`；
3. `recoveryDecision` 返回 `unknown / requested_without_send_proof / retry=false`；
4. 恢复者再次 CAS 取得发送资格 → `invalid_transition`；
5. 恢复者退回 `prepared` → `invalid_transition`；
6. 恢复者使用新身份 → `identity_mismatch`；
7. 恢复者零发送、零 Claim、零 Handler；
8. 按安全规则 `requested → unknown`，`version=9`，身份不变；
9. `unknown` 后再次尝试取得发送资格 → `invalid_transition`；
10. `unknown` 决策为 `safe_stop`，不重试、不生成新身份；
11. 记录只写入两次（requested、unknown）。

## 7. 四项执行约束落实

| 约束 | 落实 |
|---|---|
| 1. CAS 版本语义 | R1/R2 持有相同 version；R1 成功后 R2 得到 `version_mismatch`；失败者重读、重试与新身份尝试均被拒绝 |
| 2. 发送资格绑定 CAS 胜出 | 只有 CAS 成功返回 grant；`MockWorker.send/claim/handle` 校验 grant 与身份；失败者计数为 0；容量只允许消费一次 |
| 3. requested 单向安全处理 | 只允许 `requested → unknown`；不得回退或重新授予资格；unknown 为 `safe_stop`，不重试、不换身份 |
| 4. 两 worker ≠ 真实并发 | 确定性交错；报告明确两个独立 worker 对象、同一记录、相同版本、顺序 CAS；不宣称真实线程/进程/SQLite |

## 8. 结果语义

```text
P2-R-04A:
  observed_test_outcome: PASS
  result: BLOCKED
  verification_status: NOT_VERIFIED
  claim_scope: mock_behavior

P2-R-04B:
  observed_test_outcome: PASS
  result: BLOCKED
  verification_status: NOT_VERIFIED
  claim_scope: mock_behavior

mock_state_model: two independent workers + persisted prepared/requested record + CAS reference model
mock_transaction_model: none
formal_acceptance: false
```

两个 Case 属于同一批次，但各有独立 case 记录与 receipt；均不计入原 56 项 P2-C 统计。

## 9. 证据与核算

原生文件系统（WSL2 ext4）：

```text
/root/p2-evidence/p2-g3-r5-dryrun-linux-20261118T153443Z/
```

交付副本（Windows 可读，字节一致）：

```text
artifacts/p2-g3-r5-dryrun-linux-20261118T153443Z/
```

目录包含：`preflight.json`、`cases.jsonl`、`recording-receipts.jsonl`、`batch-result.json`、`batch-execution.log`、`environment-evidence.json`、`test-files-manifest-start.json`、`test-files-manifest-end.json`、`evidence-reconciliation.json`、`recorder-self-test.log`、`remediation-run.log`、`hashes.sha256`、`exit-code.txt`、`SHA256SUMS.txt`。

交付副本已按 `SHA256SUMS.txt` 逐文件复核，全部匹配。

本轮修改文件的内容身份：

```text
harness.mjs            sha256:51cf09ac959d25188dac2f1e8966555ce56936a406a646e537ab2c9e5c4721fa
remediation.test.mjs   sha256:2ac707be015684c9154b13264133114aac411c50e1bffe233b20e7b519a0533f
run-remediation.mjs    sha256:b63ec588cf34207226fc9e2c7cc4136da8e70a2478ece7cd4ce55459e41e20c1
```

未修改文件保持原哈希：

```text
preflight.mjs          sha256:f7f49bcd2499ae223877596d71e704733e576f140590fef16d2c0900392c3e0b
verify-evidence.mjs    sha256:04d0a3c782f5e1bb99351edcd2b3e93ffb03dcf5bb416e96fe5396511b74d448
contract.test.mjs      sha256:a26c6d664ade6b786f2530b6b8b41f022732c7442d2e2f51f16b66c383e93c30
case-metadata.mjs      sha256:8bbf860790ccb8818a2f86a1170d8719c3bcdb568a7a0755fac3168073e7b0a2
```

## 10. 边界与未验证项

- 只验证 test-only Mock 持久化记录模型；
- 两个独立 worker 是确定性交错模拟，不证明真实线程竞争、跨进程并发或 SQLite 原子性；
- 不验证真实进程退出、真实 SIGKILL 或跨进程恢复；
- 不证明生产 Kernel 的 Claim/Handler 实现；
- 不验证 R6 Mock Transaction；
- R5 PASS 不自动授权 R6；R6 需单独授权申请。

## 11. 复现

```bash
wsl -d Ubuntu -e bash -lc 'cd "/mnt/d/AI workspace/startnight" && node tests/p2-contract/run-remediation.mjs --evidence-dir "$HOME/p2-evidence/<dir>" --purpose G3_DRYRUN --test-name-pattern "P2-R-04(A|B)"'
node --no-warnings --test --test-concurrency=1 tests/p2-contract/evidence.test.mjs
npm test
npm run test:docs
npm run arch:lint
```

## 12. 一句话

**R5 的 test-only CAS 恢复接管已完成：prepared 路径唯一 CAS 胜出者取得一次性发送资格，失败者零发送/零 Claim/零 Handler 且身份不变；requested 路径不得重新取得资格并安全进入 unknown；证据批次 2/2 VALID、fsync 完整、退出码 0；真实并发/进程/DB 与 R6 仍未验证。**
