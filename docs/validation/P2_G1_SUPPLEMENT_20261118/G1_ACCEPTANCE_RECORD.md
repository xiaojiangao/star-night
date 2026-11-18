# P2 G1 正式验收记录

> 日期：2026-11-18
> 阶段：G1（R1 环境证据、R2 记录持久化与证据完整性）
> 决定：**G1 正式验收 PASS / CLOSED**
> 适用范围：仅限 G1 已定义的 R1/R2 与记录器/证据完整性范围
> 依据：独立复核意见（2026-11-18）与 `G1_SUPPLEMENT` 正式批次证据

## 1. 验收结论

G1 的两个遗留门禁已关闭：

| 门禁 | 结论 | 依据 |
|---|---|---|
| R1 环境证据 | **CLOSED** | 实际测试进程 netns 与 host netns 不同；环境清理键名证据完整 |
| R2 记录持久化 | **CLOSED** | case PENDING → fsync → receipt PASS → fsync → batch-result → 只读核算 VALID |
| G1 正式验收 | **PASS / CLOSED** | 补充批次 `reconciliation=VALID`，执行退出码 0，manifest 一致 |

## 2. 验收批次

| 字段 | 值 |
|---|---|
| `run_id` | `p2-g1_supplement-2026-11-18T05-33-08-879Z-bc2a48` |
| `run_purpose` | `G1_SUPPLEMENT` |
| `formal_acceptance` | `false` |
| `test_commit` | `3c49c7d8350088865eac197bb5f0a0a0750dbd1c` |
| `test_files_manifest_sha256` | `sha256:77475171a2d065315c5fcdf4fe80eab2976dc32d16ebe4198faeeea0cb01b2df` |
| `manifest_end_sha256` | `sha256:77475171a2d065315c5fcdf4fe80eab2976dc32d16ebe4198faeeea0cb01b2df` |
| `execution_status` | `SUCCESS` |
| `reconciliation` | `VALID` |
| `cases` | 3 |
| `receipts` | 3 |
| `recording errors` | 0 |

## 3. R1 环境证据

```text
isolation_command: unshare -Urn /home/admin/.local/bin/node tests/p2-contract/run-supplement.mjs
isolation_status: verified
host_netns: net:[4026531840]
self_netns: net:[4026532223]
netns_differs: true

env_clean_command: env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/tmp TMPDIR=/tmp
env_clean_status: verified
unexpected_keys: []
known_runtime_keys: [NODE_TEST_CONTEXT]
```

判定含义：

- `verified` 表示本次补充批次对声明的隔离/环境清理检查取得了可复核证据；
- 不表示整个操作系统环境绝对安全或完全隔离；
- 不记录环境变量值、凭据或秘密。

R1 结论：**PASS / CLOSED**。

## 4. R2 记录持久化

正式批次执行链：

```text
case PENDING
  → case fsync
  → receipt PASS
  → receipt fsync
  → batch-result.json
  → 只读核算
  → VALID
```

故障注入覆盖：

| 阶段 | 覆盖 |
|---|---|
| `mkdir` / `open` | 基础错误路径 |
| `case_write` | PASS |
| `case_fsync` | PASS |
| `receipt_write` | PASS |
| `receipt_fsync` | PASS |
| 正常 case + receipt | PASS |

关键反例：

```text
receipt fsync 失败
  → case 仍为 PENDING
  → 即使 receipt 文件中有 PASS
  → batch-result 不生成
  → 执行不成功
  → 该 receipt 不计入有效证据
```

记录器自测：`17/17 PASS`。

R2 结论：**PASS / CLOSED**。

## 5. 跨文件与跨进程核算

`batch-result.json` 提供批次完成标记：

```text
execution_status: SUCCESS
case_count: 3
receipt_count: 3
receipt_root_sha256: sha256:229187807458b953bccf0bb3d297125540930a02a945f5b36548322a12d4b8ea
environment_evidence_sha256: sha256:9fd81a82ee6aa2104ca8d77e9ade470291f6d0168f72836c5ab158719d87943f
manifest_end_sha256: sha256:77475171a2d065315c5fcdf4fe80eab2976dc32d16ebe4198faeeea0cb01b2df
fsync_evidence:
  batch_result: true
  evidence_directory: true
```

只读核算器：

```text
status: VALID
counts: { cases: 3, receipts: 3 }
errors: []
```

核算器检查：

- case/receipt 一一匹配；
- 无重复、无孤立、无 PENDING 无 receipt；
- 身份字段一致；
- `batch-result`、`batch-execution.log`、环境证据、manifest 一致；
- 环境状态为 `verified`。

有效证据判定：

```text
Execution SUCCESS
  AND
Reconciliation VALID
```

## 6. 失败尝试保留

正式批次之前有一次失败尝试：

```text
run_id: p2-g1_supplement-2026-11-18T05-31-41-194Z-ba331c
reconciliation: INVALID
原因: env_clean_status is not verified（NODE_TEST_CONTEXT 未进入 known runtime keys）
```

该批次保留为失败/诊断证据，不计入有效验收：

```text
artifacts/p2-g1-supplement-20261118-invalid/
```

它证明核算器不是无条件给 PASS，而是在环境证据不满足门禁时判 INVALID。

## 7. Manifest 闭环

```text
preflight
  → test_files_manifest_sha256
  → 执行
  → manifest_end_sha256
  → batch-result
  → reconciliation
```

正式批次 start/end manifest 一致：

```text
sha256:77475171a2d065315c5fcdf4fe80eab2976dc32d16ebe4198faeeea0cb01b2df
```

未发现执行期间测试文件变化。

## 8. 修改范围

已修改/新增：

```text
tests/p2-contract/**
docs/validation/P2_G1_SUPPLEMENT_REPORT.md
docs/P2_G1_ACCEPTANCE_RECORD.md
```

未修改：

```text
src/**
P1/P2 冻结设计
package.json / package-lock.json
```

未执行：

```text
原 56 项 P2-C 重跑
JCS / Probe / CAS / Mock Transaction 整改
G2
真实 Provider / 网络 / 凭据
commit / tag / push
```

## 9. 明确不声称

G1 PASS 不得解释为：

- 原 56 项 P2-C 已通过；
- Provider Contract 已验证；
- 真实 Provider 可用；
- JCS、Probe、CAS、Mock Transaction 已验证；
- G2 已授权或可自动开始；
- 整个 OS 环境绝对隔离。

正确层级：

```text
P2
├─ G1
│   ├─ R1 环境证据        CLOSED
│   ├─ R2 记录持久化      CLOSED
│   └─ G1 acceptance      PASS
├─ G2                    NOT AUTHORIZED
├─ JCS                   NOT AUTHORIZED
├─ Probe                 NOT AUTHORIZED
├─ CAS                   NOT AUTHORIZED
└─ Mock Transaction      NOT AUTHORIZED
```

## 10. 证据位置

正式证据：

```text
artifacts/p2-g1-supplement-20261118-r2/
  preflight.json
  environment-evidence.json
  test-process-environment.json
  cases.jsonl
  recording-receipts.jsonl
  recording-errors.jsonl
  batch-result.json
  batch-execution.log
  evidence-reconciliation.json
  recorder-self-test.log
  supplement-test.log
  reconciler.log
  test-files-manifest-start.json
  test-files-manifest-end.json
  SHA256SUMS.txt
```

专项报告：

```text
docs/validation/P2_G1_SUPPLEMENT_REPORT.md
```

打包文件：

```text
artifacts/P2_G1_SUPPLEMENT_20261118.zip
```

失败尝试证据：

```text
artifacts/p2-g1-supplement-20261118-invalid/
```

Git 归档副本：

```text
docs/validation/P2_G1_SUPPLEMENT_20261118/
docs/validation/P2_G1_SUPPLEMENT_20261118_INVALID/
```

## 11. 验收签字

| 项 | 内容 |
|---|---|
| 验收阶段 | G1 |
| 验收结论 | PASS / CLOSED |
| 复核人 | 项目负责人（2026-11-18 独立复核意见） |
| 复核日期 | 2026-11-18 |
| 复核范围 | R1 环境证据、R2 记录持久化、证据完整性 |
| 保留意见 | G1 通过不等于 56 项 P2-C 通过；G2 未授权 |
