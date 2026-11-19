# P2 G5 / R8 独立验收记录

> 日期：2026-11-19
> 阶段：G5 / R8 — 独立重跑与验收
> 决定：**R8 PASS / CLOSED；G5 PASS / CLOSED**
> 适用范围：仅限 P2-C 与 P2-R 的 test-only Mock/Static 验证
> 不包含：G6、真实 Provider、真实网络、真实 SQLite/WAL、真实进程崩溃恢复、生产实现

## 1. 批次身份

| 项 | 值 |
|---|---|
| `run_id` | `p2-r8_g5-2026-11-19T02-59-53-323Z-aaec9a` |
| `run_purpose` | `R8_G5` |
| `formal_acceptance` | `false` |
| `test_commit` | `154d6acde19ad1ad10ba5c4217017fda815ae7c4` |
| `r8_baseline_commit` | `154d6acde19ad1ad10ba5c4217017fda815ae7c4` |
| `git_dirty` | `false` |
| `git_status_porcelain` | `""` |

## 2. 执行结果

| 项 | 结果 |
|---|---|
| P2-C | 56/56 observed PASS |
| P2-R | 4/4 PASS |
| Recorder self-test | 17/17 PASS |
| Contract | 51/51 PASS |
| Static | 5/5 PASS |
| Cases / Receipts | 60 / 60 |
| Recording errors | 0 |
| Reconciliation | `VALID` |
| Runner exit | 0 |

P2-R 实际执行：

```text
P2-R-03
P2-R-04A
P2-R-04B
P2-R-05
```

## 3. 双层状态裁决

接受方案 A。

| 层级 | 状态 | 语义 |
|---|---|---|
| `cases.jsonl` | `BLOCKED / NOT_VERIFIED` | 原始执行记录，保留 `formal_acceptance=false` 语义 |
| `observed_test_outcome` | `PASS` | 单项测试实际观察结果 |
| `recording-receipts.jsonl` | `PASS` | 原始记录持久化凭证 |
| `r8-case-status.json` | `PASS / VERIFIED` | 基于逐项观察结果生成的 R8 派生状态 |

约束：

- 不回写 `cases.jsonl`；
- 不重新生成或替换本次批次证据；
- 不把 `formal_acceptance=false` 改为 `true`；
- 派生 `PASS / VERIFIED` 只代表 test-only Mock/Static 验证层级通过；
- 不代表真实 Provider、真实网络、真实 SQLite/WAL 或生产行为验证。

## 4. 环境门禁裁决

**R8 environment gate: `NOT_REQUIRED`**

原因：

- 本次授权范围是 test-only Mock/Static 批次；
- 不要求真实网络出口隔离；
- 不要求真实 Provider/凭据；
- 不要求子进程或数据库隔离验证。

`environment-evidence.json` 的实际声明：

```json
{
  "platform": "linux",
  "os": "Linux",
  "os_release": "6.6.114.1-microsoft-standard-WSL2",
  "node": "v22.22.3",
  "isolation_status": "not_required",
  "env_clean_status": "not_required",
  "note": "R8 is a test-only Mock/static batch; no network, provider or subprocess isolation is claimed."
}
```

边界：

- `not_required` 不是 `verified`；
- `preflight.json` 中的 `pending` 保留为启动时快照，不构成隔离通过证据；
- 不使用 G1 的隔离证据替代 R8；
- 不声称操作系统层面绝对无网络连接；
- 只确认网络隔离和环境清洁验证不属于本次 test-only 批次验收要求。

## 5. 证据核验

- `cases.jsonl`：60 条，`case_id` 唯一；
- `recording-receipts.jsonl`：60 条，`case_id` 唯一；
- Case 与 Receipt：60 项一一对应；
- `r8-case-status.json`：60 项，全部与原始 case 的身份及观察结果一致；
- P2-C：56 项全部 `observed_test_outcome=PASS`；
- P2-R：4 项全部 `observed_test_outcome=PASS`；
- Raw status：60 项 `BLOCKED / NOT_VERIFIED`；
- Derived status：60 项 `PASS / VERIFIED`；
- Recording errors：空；
- `SHA256SUMS.txt`：列出的 23 个文件均重新计算匹配；
- Manifest start/end：raw 与 normalized 均一致；
- Reconciliation：`VALID`；
- Runner exit：0。

关键哈希：

```text
test_files_manifest_sha256:
  sha256:d6fdada745ef8837d3f8d50a7d324d2b57d1f383154017f449224ab5cebfdfee

test_files_manifest_normalized_sha256:
  sha256:35c75c7f7c85a2fb8590c2d818ff838a9b0397cac6e3a0270d2a5073d1990856

receipt_root_sha256:
  sha256:fc431a353b07083ffbe266de1cb09d753090b0fec81a5c6217b68a256d36d3a0

environment_evidence_sha256:
  sha256:a7b3e9334fc76a4245912644c45c3d8fe9c8f5e10a9092fe6288863b0ee707fc
```

## 6. 验收结论

**R8 独立验收：PASS / CLOSED。**

**G5：PASS / CLOSED。**

本结论仅覆盖 P2-C 与 P2-R 的 test-only Mock/Static 验证范围。

不代表：

- 真实 Provider 验证；
- 真实网络/出口安全验证；
- 真实 SQLite/WAL；
- 真实进程崩溃恢复；
- 生产集成；
- P2 全阶段真实能力验证。

## 7. 后续门禁

| 项 | 状态 |
|---|---|
| G6 | 未授权，不自动启动 |
| 真实 Provider 接入 | 未授权 |
| 真实网络/凭据 | 未授权 |
| 生产实现 | 未授权 |
| 发布安全门禁 | 未授权 |

G6 必须重新定义真实实现、真实网络、真实 Provider 和安全边界的验证条件，不能直接继承 R8 的 Mock/Static 通过结论。

## 8. 签署

| 项 | 内容 |
|---|---|
| 验收阶段 | G5 / R8 |
| 验收结论 | PASS / CLOSED |
| 复核人 | 项目负责人（2026-11-19 独立复核） |
| 复核日期 | 2026-11-19 |
| 复核范围 | 批次身份、60 项映射、双层状态、环境门禁、证据哈希 |
| 保留意见 | 仅限 test-only Mock/Static；G6 及真实环境未授权 |
