# P2 G3 R5 正式验收记录

> 日期：2026-11-19
> 阶段：G3 / R5 — CAS 恢复接管（含 grant 绑定补强）
> 决定：**R5 补强 PASS / CLOSED**
> 适用范围：仅限 test-only Mock 持久化记录模型、CAS 恢复接管与 grant 签发/绑定
> 依据：
> - `docs/P2_MOCK_VALIDATION_REMEDIATION_PLAN.md` §8
> - `docs/P2_MOCK_VALIDATION_G3_R5_AUTHORIZATION_APPLICATION.md`
> - `docs/P2_MOCK_VALIDATION_G3_R5_SUPPLEMENT_AUTHORIZATION_APPLICATION.md`
> - `docs/validation/P2_G3_R5_SUPPLEMENT_REPORT.md`
> - 补强批次原始证据

## 1. 验收结论

| 验收项 | 结论 |
|---|---|
| P2-R-04A（prepared 接管 + 四类 grant 负向） | PASS |
| P2-R-04B（requested 反例） | PASS |
| grant 私有登记 / CAS 签发 | PASS |
| worker 对象身份绑定 | PASS |
| send 一次性消费 | PASS |
| claim / handle 授权校验 | PASS |
| unknown 后旧 grant 失效 | PASS |
| C-53 / C-54 原断言回归 | PASS |
| 证据批次 / fsync / reconciliation / 退出码 | PASS |
| 全量回归 / 文档测试 / 架构检查 | PASS |

**R5 正式结论：补强 PASS / CLOSED（2026-11-19）。**

首轮 R5 验收未通过的记录保持原样：

```text
run_id: p2-g3_dryrun-2026-11-18T15-34-43-988Z-890569
status: 首轮执行，验收未通过，不计入 R5 验收
```

## 2. 首轮缺陷与修复

首轮缺陷：`MockWorker.hasGrant()` 只检查普通对象字段，伪造 grant 可通过。

补强修复：

- grant 由 `MockTurnRecordStore` 私有 `#grants` WeakMap 登记，无公开登记接口；
- 只有成功的 `prepared → requested` CAS 签发 grant；
- metadata 绑定 worker **对象引用**，不是 `workerId` 字符串；
- 校验 `requestId` / `turnId`、记录状态与签发版本；
- `send` 由 Store 原子消费一次；`claim` / `handle` 通过 Store `validateGrant()`；
- 记录离开 `requested` 或版本变化后，旧 grant 自动失效；
- 四类负向测试：伪造 grant、复制 grant、同 ID 不同对象、重复消费。

## 3. 补强批次身份与证据索引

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

证据路径：

```text
原生:
/root/p2-evidence/p2-g3-r5-dryrun-linux-20261118T155722Z/

交付副本:
artifacts/p2-g3-r5-dryrun-linux-20261118T155722Z/
```

P2-R-04A / 04B 语义：

```text
observed_test_outcome: PASS
result: BLOCKED
verification_status: NOT_VERIFIED
claim_scope: mock_behavior
mock_state_model: two independent workers + persisted prepared/requested record + CAS reference model
mock_transaction_model: none
```

## 4. 验收边界

本次验收确认：

1. R5 的 test-only Mock 记录模型与 grant 绑定整改完成；
2. P2-R-04A / P2-R-04B 独立 PASS，各有独立 receipt；
3. C-53 / C-54 原断言未修改且回归通过；
4. 首轮批次保留，未被覆盖或改写；
5. R5 只证明 Mock 模型，不证明真实线程/进程并发、SIGKILL、SQLite/WAL/锁竞争；
6. 不证明生产 Kernel 的 Claim/Handler 实现；
7. 不构成 P2-C 正式验证；
8. R5 PASS 不自动授权 R6；R6 需单独授权申请。

## 5. 门禁状态

| 工作项 | 状态 |
|---|---|
| P1 / P2 设计冻结 | CLOSED |
| G1 / G2 | PASS / CLOSED |
| R4 | PASS / CLOSED |
| R5 首轮 | 验收未通过，历史记录保留 |
| R5 补强 | **PASS / CLOSED** |
| R6 | 未授权 |
| G3 整体 | 未完成 |
| Commit / Tag / Push | 未授权、未执行 |
| 真实 Provider | 未接入 |

## 6. 验收签署

| 项 | 值 |
|---|---|
| 验收结论 | R5 补强 PASS / CLOSED |
| 验收范围 | R5 — CAS 恢复接管与 grant 签发/绑定，test-only Mock 模型 |
| 验收决定方 | 项目负责人（本阶段批准人） |
| 验收日期 | 2026-11-19 |
| reviewer | 项目负责人 |
| review_status | `ACCEPTED` |
| 执行者 | `root`（证据批次 executor） |
| 证据状态 | 补强批次 `VALID`；首轮批次保留 |

## 7. 一句话

**R5 的 test-only CAS 恢复接管与 grant 绑定已通过补强验收并关闭；首轮未通过记录保留，真实并发/进程/DB 与 R6 仍未验证。**
