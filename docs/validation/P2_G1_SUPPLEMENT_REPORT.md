# P2 G1 补充批次报告

> 日期：2026-11-18
> 阶段：G1_SUPPLEMENT
> 状态：**补充批次执行完成；独立复核通过；G1 正式验收 PASS / CLOSED；不是 P2-C 验收。**
> 授权依据：`docs/P2_MOCK_VALIDATION_G1_CLOSURE_APPLICATION.md`（G1_SUPPLEMENT 已授权执行）
> 正式证据目录：`artifacts/p2-g1-supplement-20261118-r2/`

## 1. 结论

G1_SUPPLEMENT 完成了两项收口：

- R1：记录实际隔离命令、实际测试进程的网络命名空间、环境清理命令和环境变量键名证据；
- R2：实现 case PENDING → fsync → receipt PASS → fsync 的两阶段落盘，并增加故障注入自测、`batch-result.json` 和只读核算器。

正式补充批次结果：

```text
execution_status:              SUCCESS
recorder self-tests:           17/17 PASS
controlled supplement tests:   3/3 PASS
cases:                         3
receipts:                      3
recording errors:              0
reconciliation status:         VALID
formal_acceptance:             false
```

**这不是原 56 项 P2-C 验收。** 补充批次只证明 G1 记录器和环境证据在新批次中的行为。

## 2. 批次身份

| 字段 | 值 |
|---|---|
| `run_id` | `p2-g1_supplement-2026-11-18T05-33-08-879Z-bc2a48` |
| `run_purpose` | `G1_SUPPLEMENT` |
| `formal_acceptance` | `false` |
| `test_commit` | `3c49c7d8350088865eac197bb5f0a0a0750dbd1c` |
| `git_branch` | `m0a-runtime` |
| `git_dirty` | `true`（G1 测试整改未提交，符合补充批次） |
| `design_version` | `v2.3.3` |
| `design_sha256` | `sha256:db26d639b958a909b4d864d705f2aff12e08ef091287ca2000a3856d31d94c98` |
| `test_files_manifest_sha256` | `sha256:77475171a2d065315c5fcdf4fe80eab2976dc32d16ebe4198faeeea0cb01b2df` |
| `manifest_end_sha256` | `sha256:77475171a2d065315c5fcdf4fe80eab2976dc32d16ebe4198faeeea0cb01b2df` |
| `executor` | `admin` |

`test-files-manifest-start.json` 与 `test-files-manifest-end.json` 的 manifest 哈希一致，执行期间测试文件未变化。

## 3. R1 环境证据

`environment-evidence.json`：

```text
isolation_command: unshare -Urn /home/admin/.local/bin/node tests/p2-contract/run-supplement.mjs
isolation_status: verified
isolation_evidence:
  host_netns: net:[4026531840]
  self_netns: net:[4026532223]
  netns_differs: true
  test_process_pid: 267
  test_process_parent_pid: 261
```

```text
env_clean_command: env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/tmp TMPDIR=/tmp
env_clean_status: verified
env_clean_evidence:
  env_keys:
    - HOME
    - NODE_TEST_CONTEXT
    - P2_EVIDENCE_DIR
    - P2_PREFLIGHT
    - P2_RUN_PURPOSE
    - P2_TEST_COMMIT
    - P2_TEST_FILES_MANIFEST_SHA256
    - PATH
    - TMPDIR
  unexpected_keys: []
  known_runtime_keys: [NODE_TEST_CONTEXT]
```

说明：

- `cases.jsonl` 中的 `environment` 是 preflight 写入时的快照，状态为 `pending`；最终环境状态以 `environment-evidence.json` 为准；
- `isolation_status=verified` 来自实际测试进程 netns 与 host netns 不同，而不是环境变量声明；
- `NODE_TEST_CONTEXT` 是 Node 测试运行器注入的已知运行时键，不是敏感变量；
- `env_clean_evidence` 不包含变量值、凭据或秘密。

## 4. R2 两阶段落盘与故障注入

### 4.1 受控样本

| case_id | observed | case recording_status | receipt recording_status | result |
|---|---|---|---|---|
| G1-SUP-01 | PASS | PENDING | PASS | BLOCKED |
| G1-SUP-02 | FAIL | PENDING | PASS | BLOCKED |
| G1-SUP-03 | PASS | PENDING | PASS | BLOCKED |

- `G1-SUP-02` 是受控失败样本，用于证明断言失败也会记录 `observed_test_outcome=FAIL` 和实际错误，然后才重抛；
- `G1-SUP-03` 的第一个记录成功，第二个重复 ID 被拒绝；
- 所有 case 的 `result=BLOCKED`、`verification_status=NOT_VERIFIED`；
- `recording-errors.jsonl` 为空，本次正式批次没有记录器写入错误。

### 4.2 记录器自测

```text
tests/p2-contract/evidence.test.mjs: 17/17 PASS
```

覆盖：

- preflight 身份、测试文件排序和 manifest；
- PENDING case + PASS receipt；
- 测试失败先记录再重抛；
- 身份字段不可覆盖；
- 缺字段、缺 preflight、重复 ID、非法枚举；
- `PASS`/`VERIFIED` 不一致；
- `executor==reviewer`；
- 证据写入失败；
- `case_write`、`case_fsync`、`receipt_write`、`receipt_fsync` 故障注入；
- 故障阶段 `failure_stage` 命中。

故障注入结果确认：

- `case_write` 失败：无完整 case 记录；
- `case_fsync` 失败：case 为 `PENDING`，无 receipt；
- `receipt_write` 失败：case 为 `PENDING`，无 receipt；
- `receipt_fsync` 失败：case 为 `PENDING`，receipt 文件可能有 PASS，但批次失败，且没有 `batch-result.json`。

自测日志：`artifacts/p2-g1-supplement-20261118-r2/recorder-self-test.log`

## 5. 批次完成与核算

`batch-result.json`：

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

核算器检查了：

- case/receipt 一一匹配；
- 无重复、无孤立、无 PENDING 无 receipt；
- `run_id`、`run_purpose`、`test_commit`、`test_files_manifest_sha256` 一致；
- `batch-result`、`batch-execution.log`、环境证据和 manifest 一致；
- 环境 `isolation_status`/`env_clean_status` 为 `verified`。

执行日志：`artifacts/p2-g1-supplement-20261118-r2/batch-execution.log`
核算器日志：`artifacts/p2-g1-supplement-20261118-r2/reconciler.log`

## 6. 执行退出码与日志

```text
runner exit:              0
recorder self-test exit:  0
supplement test exit:     0
reconciler exit:          0
```

相关日志：

- `recorder-self-test.log`
- `supplement-test.log`
- `reconciler.log`
- `batch-execution.log`

## 7. 文件变更与冻结检查

修改：

```text
tests/p2-contract/harness.mjs
tests/p2-contract/contract.test.mjs
tests/p2-contract/static/scan.test.mjs
```

新增：

```text
tests/p2-contract/preflight.mjs
tests/p2-contract/case-metadata.mjs
tests/p2-contract/evidence.test.mjs
tests/p2-contract/supplement.test.mjs
tests/p2-contract/run-supplement.mjs
tests/p2-contract/run-supplement.sh
tests/p2-contract/verify-evidence.mjs
docs/validation/P2_G1_SUPPLEMENT_REPORT.md
```

未修改：

```text
src/**
docs/P2_PROVIDER_CONTRACT_DESIGN.md
docs/REAL_PROVIDER_GATE_DESIGN_v1.md
docs/P1_*.md
docs/P2_PROVIDER_CONTRACT_FREEZE*.md
package.json / package-lock.json
```

`git diff --stat` 只包含 `tests/p2-contract/` 的 test-only 变更。详见 `artifacts/p2-g1-supplement-20261118-r2/diff-stat.txt` 和 `git-status.txt`。

## 8. 一次失败尝试的说明

在正式补充批次之前，有一次实现检查尝试：

```text
run_id: p2-g1_supplement-2026-11-18T05-31-41-194Z-ba331c
reconciliation: INVALID
error: env_clean_status is not verified
原因: Node 测试运行器注入 NODE_TEST_CONTEXT，未被允许键清单识别
```

该尝试未计入有效证据，保留了失败证据；正式批次为 `...-r2`，已将 `NODE_TEST_CONTEXT` 记录为已知运行时键并重新核算。

失败证据目录：

```text
artifacts/p2-g1-supplement-20261118-invalid/
docs/validation/P2_G1_SUPPLEMENT_20261118_INVALID/
```

正式证据的 Git 归档副本：

```text
docs/validation/P2_G1_SUPPLEMENT_20261118/
```

## 9. 未验证与边界

G1_SUPPLEMENT 没有处理：

- 原 56 项 P2-C 重跑；
- JCS / RFC 8785 整改（G2）；
- Probe 过期与清理（G3）；
- 恢复者 CAS 接管（G3）；
- Mock Transaction all-or-nothing（G3）；
- C-44/C-45 补强（G4）；
- 生产 Provider/Adapter/ModelRouter；
- 真实 Ollama/DeepSeek、真实网络、真实凭据；
- 真实 SIGKILL、真实数据库事务；
- P3～P6。

因此：

> **G1_SUPPLEMENT 完成不等于 G1 正式验收通过，也不等于 56 项 P2-C 通过。**
> 它只证明新批次的环境证据、两阶段落盘、故障注入和只读核算结果。

## 10. 复核状态与下一步

| 项 | 值 |
|---|---|
| reviewer | 项目负责人（2026-11-18 独立复核） |
| review_status | `ACCEPTED` |
| G1 正式验收 | PASS / CLOSED |
| G2 | 未授权 |

G1 正式验收记录见 `docs/P2_G1_ACCEPTANCE_RECORD.md`。G2 仍需独立授权申请。
