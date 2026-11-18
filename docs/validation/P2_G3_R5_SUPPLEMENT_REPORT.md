# P2 G3 R5 补强专项报告 — Grant 签发与绑定

> 日期：2026-11-18
> 阶段：G3 / R5 补强（方案 5.1）
> 授权：R5 补强有条件批准（2026-11-18）
> 状态：**R5 补强 PASS / CLOSED（2026-11-19）；验收记录见 `docs/P2_G3_R5_ACCEPTANCE_RECORD.md`；R6 未授权；G3 整体未完成**
> 边界：只验证 test-only Mock 的 grant 签发与绑定；不验证真实并发、真实进程、SQLite 或生产 Provider。

## 1. 结论摘要

| 项 | 结果 |
|---|---|
| P2-R-04A（prepared 接管 + 四类 grant 负向测试） | 1/1 PASS，独立 receipt |
| P2-R-04B（requested 反例） | 1/1 PASS，独立 receipt |
| C-53 回归 | PASS（断言未修改） |
| C-54 回归 | PASS（断言未修改） |
| 记录器自测 | 17/17 PASS |
| G3_DRYRUN 补强批次 | 2 cases / 2 receipts，`VALID`，0 errors |
| `batch_result` / `evidence_directory` fsync | true / true |
| runner 实际退出码 | 0 |
| `npm test` | 622/622 |
| `test:docs` | 21/21 |
| `arch:lint` | PASS |

首轮批次已保留且未被改写：

```text
p2-g3_dryrun-2026-11-18T15-34-43-988Z-890569   # 首轮，验收未通过，不计入
```

## 2. 补强批次身份

```text
run_id: p2-g3_dryrun-2026-11-18T15-57-22-677Z-ad0d2a
run_purpose: G3_DRYRUN
formal_acceptance: false
test_commit: 3f5d8f6a70892710104a236c2022a5d6ff014059
git_dirty: true
test_files_manifest_sha256: sha256:d0b828019b241a919491bbe3953574dad109e8ebb5d3c1f1f9179fe5cd85c97e
design_sha256: sha256:4c63d783ea9393e01a8a0fec155ecd4adba650c17c135ac92d4caec2fa2d407e
cases: 2 / receipts: 2
receipt_root_sha256: sha256:f6a7676a47979a402cb21073f5d158a3530b0b2a5d340f501c88a927e30e0e6c
environment_evidence_sha256: sha256:f181e8cc45aee04c870d04af2925cc1d540e95871622e9807eab6da2c6a20add
fsync_evidence: batch_result=true, evidence_directory=true
runner_exit_code: 0
reconciliation: VALID
```

## 3. 缺陷与修复

首轮缺陷：`MockWorker.hasGrant()` 只检查普通对象字段，伪造 grant 可以通过。

补强后：

1. `MockTurnRecordStore` 私有持有 `#grants = WeakMap`；
2. 只有成功的 `prepared → requested` CAS 创建并登记 grant；
3. grant 对象冻结，仅含诊断字段；授权状态全部在 Store 私有 metadata 中；
4. metadata 绑定 **worker 对象引用**、`recordId`、`requestId`、`turnId`、签发 `version`、`sendRemaining`；
5. `send` / `claim` / `handle` 均通过 Store 验证，不读取 grant 公共字段做信任判断；
6. `send` 消费一次后 `sendRemaining=0`；
7. 记录离开 `requested`（如进入 `unknown`）或版本变化后，旧 grant 验证失败；
8. 没有公开方法可绕过 CAS 登记 grant。

失败原因：

```text
grant_not_issued
grant_worker_mismatch
grant_identity_mismatch
grant_record_invalid
grant_consumed
worker_required
```

## 4. 四类负向测试

| 场景 | 预期 | 结果 |
|---|---|---|
| 未经过 CAS 的伪造 grant | `grant_not_issued`，计数 0 | PASS |
| 胜出者 grant 复制给另一个 worker | `grant_worker_mismatch`，计数 0 | PASS |
| 相同 `workerId` 的不同 worker 对象 | `grant_worker_mismatch`，计数 0 | PASS |
| 重复消费已使用 grant | `grant_consumed`，`sendCalls` 仍为 1 | PASS |
| 记录进入 `unknown` 后旧 grant | `grant_record_invalid`，send/claim/handle 全拒绝 | PASS |

## 5. P2-R-04A / P2-R-04B

### 5.1 P2-R-04A

- 初始 `prepared`、`version=7`；
- worker-A 读取后退出，不执行 CAS；
- R1/R2 持有相同 version 竞争 `prepared → requested`；
- R1 胜出，`version=8`、`state=requested`；
- R2 返回 `version_mismatch`；
- 胜出者使用原 `request_id` / `turn_id`；
- 胜出者 `send` 一次成功，第二次 `grant_consumed`；
- 失败者与同 ID 新对象均被拒绝，计数 0；
- 失败者重试/新身份 CAS 被拒绝；
- 记录只写入一次。

### 5.2 P2-R-04B

- worker-A CAS 成功后退出，记录 `requested`；
- `recoveryDecision` 返回 `unknown`，`retry=false`；
- 恢复者不得重新取得发送资格；
- 不得退回 `prepared`；
- 新身份被拒绝；
- `requested → unknown` 安全停止；
- `unknown` 后旧 grant 的 `send` / `claim` / `handle` 全部 `grant_record_invalid`；
- 不生成新身份；
- 记录只写入两次。

## 6. 验收条件落实

| 条件 | 落实 |
|---|---|
| CAS 签发 | 只有成功 `prepared → requested` 签发 grant |
| 伪造 grant | `grant_not_issued`，计数 0 |
| grant 复制 | `grant_worker_mismatch` |
| 同 ID 不同对象 | `grant_worker_mismatch` |
| 重复 send | `grant_consumed`，`sendCalls=1` |
| unknown 撤销 | `grant_record_invalid` |
| 唯一胜者身份 | 使用原 `request_id` / `turn_id` |
| 失败者副作用 | send/claim/handler 计数全 0 |
| requested 反例 | 不恢复资格、不回退、不新建身份 |
| C-53 / C-54 | 原断言回归 PASS |
| 证据 | 2 cases / 2 receipts，fsync 完整，VALID，exit 0 |

## 7. 结果语义

```text
P2-R-04A: observed PASS, result BLOCKED, verification NOT_VERIFIED, claim_scope mock_behavior
P2-R-04B: observed PASS, result BLOCKED, verification NOT_VERIFIED, claim_scope mock_behavior
mock_state_model: two independent workers + persisted prepared/requested record + CAS reference model
mock_transaction_model: none
formal_acceptance: false
```

两个 Case 属于同一补强批次，各有独立 case 记录与 receipt；不计入原 56 项 P2-C 统计。

## 8. 证据与核算

原生文件系统（WSL2 ext4）：

```text
/root/p2-evidence/p2-g3-r5-dryrun-linux-20261118T155722Z/
```

交付副本：

```text
artifacts/p2-g3-r5-dryrun-linux-20261118T155722Z/
```

目录包含：`preflight.json`、`cases.jsonl`、`recording-receipts.jsonl`、`batch-result.json`、`batch-execution.log`、`environment-evidence.json`、`test-files-manifest-start.json`、`test-files-manifest-end.json`、`evidence-reconciliation.json`、`recorder-self-test.log`、`remediation-run.log`、`hashes.sha256`、`exit-code.txt`、`SHA256SUMS.txt`。

交付副本已按 `SHA256SUMS.txt` 逐文件复核，全部匹配。

本轮修改文件内容身份：

```text
harness.mjs            sha256:1b9503fbcf48fb45197673a6c2c36b3a372b5dc1ba6605920387fdeafe27ef7b
remediation.test.mjs   sha256:968d7c57260c5cbada73c73d305ea1a323ea2523168c4aab12598ba85f25a205
```

未修改文件保持原哈希：

```text
preflight.mjs          sha256:f7f49bcd2499ae223877596d71e704733e576f140590fef16d2c0900392c3e0b
verify-evidence.mjs    sha256:04d0a3c782f5e1bb99351edcd2b3e93ffb03dcf5bb416e96fe5396511b74d448
run-remediation.mjs    sha256:b63ec588cf34207226fc9e2c7cc4136da8e70a2478ece7cd4ce55459e41e20c1
contract.test.mjs      sha256:a26c6d664ade6b786f2530b6b8b41f022732c7442d2e2f51f16b66c383e93c30
case-metadata.mjs      sha256:8bbf860790ccb8818a2f86a1170d8719c3bcdb568a7a0755fac3168073e7b0a2
```

## 9. 边界与未验证项

- 只验证 test-only Mock 的 grant 签发与绑定；
- 两个 worker 是确定性交错，不证明真实线程竞争、跨进程并发或 SQLite 原子性；
- 不验证真实进程退出、SIGKILL、跨进程恢复；
- 不证明生产 Kernel 的 Claim/Handler 实现；
- 不验证 R6 Mock Transaction；
- 首轮 R5 批次保留，不改写为 PASS；
- R5 补强 PASS 不自动授权 R6。

## 10. 复现

```bash
wsl -d Ubuntu -e bash -lc 'cd "/mnt/d/AI workspace/startnight" && node tests/p2-contract/run-remediation.mjs --evidence-dir "$HOME/p2-evidence/<dir>" --purpose G3_DRYRUN --test-name-pattern "P2-R-04(A|B)"'
node --no-warnings --test --test-concurrency=1 tests/p2-contract/evidence.test.mjs
npm test
npm run test:docs
npm run arch:lint
```

## 11. 一句话

**R5 补强已把发送资格从“可伪造的普通对象”改为“Store 私有签发、绑定 worker 对象、可消费且随记录失效”的凭证；P2-R-04A/B 均 PASS，四类负向测试全部拒绝，证据批次 2/2 VALID、fsync 完整、退出码 0；真实并发/进程/DB 与 R6 仍未验证。**
