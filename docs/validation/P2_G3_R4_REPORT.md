# P2 G3 R4 专项报告 — Probe 过期与迟到结果拒绝

> 日期：2026-11-18
> 阶段：G3 / R4
> 授权：R4 单项有条件批准（2026-11-18）
> 状态：**R4 PASS / CLOSED（2026-11-18）；验收记录见 `docs/P2_G3_R4_ACCEPTANCE_RECORD.md`；R5 / R6 未授权；G3 整体未完成**
> 边界：只验证 test-only Mock 状态机；不验证真实并发、真实计时器、真实进程或数据库。

## 1. 结论摘要

| 项 | 结果 |
|---|---|
| P2-R-03 | 1/1 PASS |
| C-52 回归 | PASS（断言未修改） |
| 记录器自测 | 17/17 PASS |
| G3_DRYRUN 批次 | `VALID`，0 errors |
| `batch_result` / `evidence_directory` fsync | true / true |
| runner 实际退出码 | 0 |
| `npm test` | 622/622 |
| `test:docs` | 21/21 |
| `arch:lint` | PASS |

明确不成立的结论：

- R4 PASS 不代表真实并发、真实计时器或真实进程行为已验证；
- 不代表 Provider 请求、ToolCall 或持久化记录的端到端幂等；
- 不代表 R5 CAS 恢复接管或 R6 Mock Transaction 已验证；
- 不代表 G3 整体完成。

## 2. 批次身份

```text
run_id: p2-g3_dryrun-2026-11-18T15-08-08-496Z-cf4bee
run_purpose: G3_DRYRUN
formal_acceptance: false
test_commit: 3f5d8f6a70892710104a236c2022a5d6ff014059
git_dirty: true
test_files_manifest_sha256: sha256:8ff5dff0435dac99351c0abf7f22db8cd9611af4e72c6367cb5df2b3b7f5a120
design_sha256: sha256:4c63d783ea9393e01a8a0fec155ecd4adba650c17c135ac92d4caec2fa2d407e
cases: 1 / receipts: 1
receipt_root_sha256: sha256:0b33f968223ef2de347f3c6c20dd09ad27a2459c59f93ebdf9f7d280e37a4d46
environment_evidence_sha256: sha256:f181e8cc45aee04c870d04af2925cc1d540e95871622e9807eab6da2c6a20add
fsync_evidence: batch_result=true, evidence_directory=true
runner_exit_code: 0
reconciliation: VALID
```

`test_commit` 仅表示测试执行时的 Git HEAD 基线；`git_dirty=true` 表示执行时存在未提交变更；实际测试文件身份以 `test_files_manifest_sha256` 为准。

## 3. 改动文件

| 文件 | 改动 |
|---|---|
| `tests/p2-contract/harness.mjs` | `CircuitBreaker.completeProbe()` 在状态更新前检查 `now >= expiresAt`，过期结果返回 `{ applied: false, reason: 'probe_expired' }` 且不改变任何状态；`G3_DRYRUN` 纳入 BLOCKED/NOT_VERIFIED 语义 |
| `tests/p2-contract/remediation.test.mjs` | 新增：P2-R-03 |
| `tests/p2-contract/preflight.mjs` | 允许 `G3_DRYRUN` |
| `tests/p2-contract/verify-evidence.mjs` | 只读核算器支持 `G3_DRYRUN` 的 BLOCKED/NOT_VERIFIED 语义 |
| `tests/p2-contract/run-remediation.mjs` | 新增：G3 阶段证据编排，复用 G1/G2 持久化协议 |
| `docs/validation/P2_G3_R4_REPORT.md` | 本报告 |
| `docs/P2_MOCK_VALIDATION_G3_AUTHORIZATION_APPLICATION.md` | 记录 R4 授权与执行状态 |

未修改：`contract.test.mjs`、`case-metadata.mjs`、P1/P2 冻结设计、`src/`、`package.json`、G1/G2 已验收证据、JCS 实现与固定向量。

## 4. P2-R-03 设计

可控时钟与显式固定参数：

```text
threshold=1
cooldownMs=100
probeTtlMs=100
```

时间线：

```text
t=0     recordFailure -> open，cooldownUntil=100
t=100   acquireProbe(A) -> half-open，generation=2，expiresAt=200
t=250   completeProbe(A, success) -> applied=false / probe_expired
t=251   completeProbe(A, failure) -> applied=false / probe_expired
t=252   expireProbe() -> true，open，generation=3，cooldownUntil=352
t=253   旧 A token -> applied=false
t=351   acquireProbe(B) -> null（cooldown 未结束）
t=352   acquireProbe(B) -> half-open，generation=4，expiresAt=452
t=353   旧 A token -> applied=false，状态不变
t=353   completeProbe(B, success) -> closed，generation=5
t=354   旧 A token -> applied=false
t=355   已消费的 B token -> applied=false
```

过期提交前后逐字段断言：

| 字段 | 断言 |
|---|---|
| `state` | 保持 `half-open` |
| `failures` | 保持 `[0]` |
| `generation` | 保持 2 |
| `probe` | 保留原租约对象（token、requestId、generation、expiresAt） |
| `cooldownUntil` | 保持 100 |

随后显式 `expireProbe()` 才允许 `open + cooldown` 状态转换。

## 5. 三条执行说明落实

| 说明 | 落实 |
|---|---|
| 1. cooldown 必须确定 | 测试显式使用 `cooldownMs=100`、`probeTtlMs=100`，并推进可控时钟到 `cooldownUntil`；不依赖真实等待或默认值 |
| 2. 过期结果拒绝必须保持状态不变 | `completeProbe()` 先做 token 匹配，再做有效期检查；过期时直接返回，不写任何状态。测试逐字段比较前后快照 |
| 3. “只结算一次”限定 Mock 层 | 只断言同一 Probe token 的过期/重复/迟到结果不得提交或污染 generation；`limitations` 明确不证明 Provider/ToolCall/持久化端到端幂等 |

## 6. 结果语义

```text
case_id: P2-R-03
observed_test_outcome: PASS
recording_status: PENDING（由 receipt 记录 PASS）
result: BLOCKED
verification_status: NOT_VERIFIED
claim_scope: mock_behavior
mock_state_model: CircuitBreaker in-memory probe lease
mock_transaction_model: none
formal_acceptance: false
```

`P2-R-03` 不计入原 56 项 P2-C 统计，也不改变 C-52 的状态。

## 7. 证据与核算

原生文件系统（WSL2 ext4）：

```text
/root/p2-evidence/p2-g3-r4-dryrun-linux-20261118T150807Z/
```

交付副本（Windows 可读，字节一致）：

```text
artifacts/p2-g3-r4-dryrun-linux-20261118T150807Z/
```

目录包含：`preflight.json`、`cases.jsonl`、`recording-receipts.jsonl`、`batch-result.json`、`batch-execution.log`、`environment-evidence.json`、`test-files-manifest-start.json`、`test-files-manifest-end.json`、`evidence-reconciliation.json`、`recorder-self-test.log`、`remediation-run.log`、`hashes.sha256`、`exit-code.txt`、`SHA256SUMS.txt`。

交付副本已按 `SHA256SUMS.txt` 逐文件复核，全部匹配。

本轮修改文件的内容身份：

```text
harness.mjs            sha256:e57e26735d0451ffc9a65d7ccf7e94d854fe1f4e5d1e2bd00662dd4d0ac72716
remediation.test.mjs   sha256:5f797cb4d297764d22856d11dbaec302757f2a1f6d329c68b56ff4b7dfa4d01a
preflight.mjs          sha256:f7f49bcd2499ae223877596d71e704733e576f140590fef16d2c0900392c3e0b
verify-evidence.mjs    sha256:04d0a3c782f5e1bb99351edcd2b3e93ffb03dcf5bb416e96fe5396511b74d448
run-remediation.mjs    sha256:b12d43dd09ee86a19bf1d2aaace617838381508ad303d8d6112ff2cf9f586bbd
```

未修改文件保持原哈希，例如：

```text
contract.test.mjs      sha256:a26c6d664ade6b786f2530b6b8b41f022732c7442d2e2f51f16b66c383e93c30
case-metadata.mjs      sha256:8bbf860790ccb8818a2f86a1170d8719c3bcdb568a7a0755fac3168073e7b0a2
```

## 8. 边界与未验证项

- 只验证 `CircuitBreaker` 的 test-only Mock 状态机；
- 不验证真实并发、真实计时器、真实进程退出或 SIGKILL；
- 不验证真实 SQLite 事务、WAL、锁竞争；
- 不验证 Provider 请求、ToolCall 或持久化记录的端到端幂等；
- 不验证 R5 的 CAS 恢复接管，也不验证 R6 的 Mock Transaction；
- R4 PASS 不自动授权 R5；R5 需单独授权申请。

## 9. 复现

```bash
wsl -d Ubuntu -e bash -lc 'cd "/mnt/d/AI workspace/startnight" && node tests/p2-contract/run-remediation.mjs --evidence-dir "$HOME/p2-evidence/<dir>" --purpose G3_DRYRUN'
node --no-warnings --test --test-concurrency=1 tests/p2-contract/evidence.test.mjs
npm test
npm run test:docs
npm run arch:lint
```

## 10. 一句话

**R4 的 test-only Probe 过期检查已完成：过期未清理的迟到成功与失败均被拒绝且状态不变，清理后旧 token 失效、新 generation 不被污染；证据批次 VALID、fsync 完整、退出码 0；真实并发/进程/DB 与 R5/R6 仍未验证。**
