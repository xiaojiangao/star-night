# P2 R8 独立重跑报告模板

> 状态：**模板；R8 执行后填写，不得预填 PASS。**
> 批次：`R8_G5`
> 边界：test-only Mock/静态；不验证真实 Provider、网络、SQLite、SIGKILL。

## 1. 批次身份

```text
run_id:
run_purpose: R8_G5
formal_acceptance: false
test_commit:
r8_baseline_commit:
test_files_manifest_sha256:
manifest_end_sha256:
git_dirty: false
```

## 2. 执行结果

```text
runner_exit:
recorder_self_test_exit:
remediation_exit:
contract_exit:
static_exit:
reconciliation:
```

## 3. 56 项 P2-C 状态

按 `verification_level` / `claim_scope` 分列，逐项记录：

| case_id | observed | result | verification_status | limitations |
|---|---|---|---|---|

汇总：

```text
P2-C: 56
PASS / VERIFIED:
FAIL / NOT_VERIFIED:
BLOCKED / NOT_VERIFIED:
BLOCKED / DEFERRED:
```

## 4. P2-R 专项

实际执行的 P2-R 与未重跑项必须分别列出：

| case_id | observed | result | verification_status | limitations |
|---|---|---|---|---|

```text
P2-R executed:
P2-R not rerun:
```

## 5. 证据与核算

- `cases.jsonl`
- `recording-receipts.jsonl`
- `recording-errors.jsonl`
- `r8-case-status.json`
- `batch-result.json`
- `batch-execution.log`
- `evidence-reconciliation.json`
- `test-files-manifest-start.json`
- `test-files-manifest-end.json`

核算器必须为 `VALID`；执行退出码必须为 0；manifest start/end 必须一致。

## 6. 明确不声称

- 原 56 项 P2-C 全部通过（以逐项状态为准）；
- Provider Contract 已验证；
- 真实 Provider/网络/SQLite/SIGKILL 已验证；
- G6 已通过；
- P2 Mock/静态已最终冻结。

## 7. 独立复核

```text
reviewer:
review_status: PENDING
G6: 未授权
```
