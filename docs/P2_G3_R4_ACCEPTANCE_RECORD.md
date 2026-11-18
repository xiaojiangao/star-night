# P2 G3 R4 正式验收记录

> 日期：2026-11-18
> 阶段：G3 / R4 — Probe 过期与迟到结果拒绝
> 决定：**R4 PASS / CLOSED**
> 适用范围：仅限 test-only `CircuitBreaker` Mock 状态机的 R4 整改与验收
> 依据：
> - `docs/P2_MOCK_VALIDATION_REMEDIATION_PLAN.md` §7
> - `docs/P2_MOCK_VALIDATION_G3_AUTHORIZATION_APPLICATION.md`（R4 单项授权）
> - `docs/validation/P2_G3_R4_REPORT.md`
> - `G3_DRYRUN` 批次原始证据

## 1. 验收结论

| 验收项 | 结论 |
|---|---|
| `completeProbe()` 过期检查 | PASS |
| 过期成功拒绝且状态不变 | PASS |
| 过期失败拒绝且状态不变 | PASS |
| 显式 `expireProbe()` 才执行清理 | PASS |
| 冷却时间与 Probe B 获取时间线 | PASS |
| 旧 token 不污染新 generation | PASS |
| Probe B 正常成功及重复结果拒绝 | PASS |
| C-52 原断言回归 | PASS |
| 证据记录与 fsync | PASS |
| reconciliation / runner | PASS（`VALID` / 0） |
| 全量测试 / 文档测试 / 架构检查 | PASS |

**R4 正式结论：PASS / CLOSED（2026-11-18）。**

## 2. 成功计数澄清

`CircuitBreaker` 参考状态机**不存在独立成功计数或成功统计字段**。

`recordSuccess()` 在 `half-open` 下的全部状态副作用：

```text
state: half-open -> closed
failures: 清空
generation: +1
probe: null
```

`completeProbe()` 对过期结果在调用 `recordSuccess()` 或 `recordFailure()` 之前直接返回：

```js
if (now >= this.probe.expiresAt) {
  return { applied: false, reason: 'probe_expired' };
}
```

`P2-R-03` 的提交前后快照覆盖 `state`、`failures`、`generation`、`probe`、`cooldownUntil`，即该状态机中所有可能被成功路径修改的字段。因此“过期成功不增加成功计数”在本模型中已由“过期路径不触发任何成功路径副作用”充分证明，不构成测试遗漏。

`key` 未纳入快照，但本类中没有任何方法读取或修改 `key`，不影响本项验收。

## 3. 批次身份与证据索引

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

证据路径：

```text
原生:
/root/p2-evidence/p2-g3-r4-dryrun-linux-20261118T150807Z/

交付副本:
artifacts/p2-g3-r4-dryrun-linux-20261118T150807Z/
```

`P2-R-03` 语义：

```text
observed_test_outcome: PASS
result: BLOCKED
verification_status: NOT_VERIFIED
claim_scope: mock_behavior
mock_state_model: CircuitBreaker in-memory probe lease
mock_transaction_model: none
```

## 4. 验收边界

本次验收确认：

1. R4 的 test-only Mock 状态机整改完成；
2. P2-R-03 专项断言通过；
3. `G3_DRYRUN` 证据批次有效，记录语义保持 `BLOCKED / NOT_VERIFIED`；
4. R4 不扩大为 P2-C 正式验证，不证明真实 Provider 请求、真实并发、真实进程、SQLite/WAL 或持久化幂等；
5. 不改变 P1/P2 冻结设计，也不重新打开 G1/G2；
6. R4 PASS 不自动授权 R5；R5 需单独授权申请。

## 5. 门禁状态

| 工作项 | 状态 |
|---|---|
| P1 / P2 设计冻结 | CLOSED |
| G1 / G2 | PASS / CLOSED |
| R4 | **PASS / CLOSED** |
| R5 | 未授权 |
| R6 | 未授权 |
| G3 整体 | 未完成 |
| Commit / Tag / Push | 未授权、未执行 |
| 真实 Provider | 未接入 |

## 6. 验收签署

| 项 | 值 |
|---|---|
| 验收结论 | R4 PASS / CLOSED |
| 验收范围 | R4 — Probe 过期与迟到结果拒绝，test-only Mock 状态机 |
| 验收决定方 | 项目负责人（本阶段批准人） |
| 验收日期 | 2026-11-18 |
| reviewer | 项目负责人 |
| review_status | `ACCEPTED` |
| 执行者 | `root`（证据批次 executor） |
| 证据状态 | `G3_DRYRUN` 批次 `VALID` |

## 7. 一句话

**R4 的 test-only Probe 过期检查已通过验收并关闭；R5 / R6 与 G3 整体仍未授权或未完成。**
