# P2 R8 独立重跑与验收授权申请

> 日期：2026-11-19
> 状态：**R8 有条件批准（2026-11-19）；执行授权暂不生效，待 G4.5 独立授权与 clean commit；G4.5/G5/G6 未授权。**
> 依据：
> - `docs/P2_MOCK_VALIDATION_REMEDIATION_PLAN.md` R8 / G4.5 / G5 / G6
> - `docs/P2_G4_R7_ACCEPTANCE_RECORD.md`（R7 PASS / CLOSED）
> - `docs/HANDOFF_P2_20261119.md`
> 阶段映射：R8 = 独立重跑；G4.5 = test-only 提交准备；G5 = 正式整改批次；G6 = 正式验收

## 1. 当前状态

| 项 | 状态 |
|---|---|
| G1 | PASS / CLOSED |
| G2 | PASS / CLOSED |
| R4 | PASS / CLOSED |
| R5 | PASS / CLOSED |
| R6 | PASS / CLOSED |
| R7 | PASS / CLOSED |
| R8 | **未授权；本申请唯一请求** |
| G3 整体 | 未申请整体验收 |
| G4 整体 | R7 已关闭；R8 及后续未授权 |
| G4.5 | 未授权；申请见 `docs/P2_MOCK_VALIDATION_G4_5_AUTHORIZATION_APPLICATION.md` |
| G5 | 未授权 |
| G6 | 未授权 |
| 真实 Provider / 网络 / SQLite / SIGKILL | 未授权 |
| P1/P2 冻结设计 | 保持不变 |

R8 不重新打开 G1/G2/R4/R5/R6/R7，也不修改其已验收实现或证据。

## 2. 申请目的

申请获得 **R8 独立重跑与验收** 的执行授权，用于：

1. 在干净提交上运行一次完整 P2-C 验证矩阵；
2. 运行 P2-R 整改专项测试（最多 8 项）；
3. 生成单一正式批次、完整证据、只读核算和最终报告；
4. 为 G6 正式验收提供唯一有效批次。

R8 不是重做 G1/G2/R4–R7，也不是把 Mock/静态结果升级为真实 Provider 验证。

## 3. 前置门禁：G4.5

R8 不能在 dirty worktree 上运行。必须先完成 G4.5：

| 项 | 要求 |
|---|---|
| 提交范围 | 仅 test-only 变更与验证文档 |
| 不提交 | `src/`、P1/P2 冻结设计、`artifacts/` 证据、生产代码 |
| 提交前检查 | 冻结文件未改；测试代码定稿；`git diff` 仅限允许文件 |
| 提交后检查 | worktree clean；记录 commit hash |
| 提交权限 | **单独授权；本申请不自动授予 G4.5** |

G4.5 完成后，R8/G5 才能在干净提交上运行。

## 4. R8 允许范围

### 4.1 执行

- 运行原 56 项 P2-C（contract + static）；
- 运行 P2-R 整改专项测试（最多 8 项）；
- 运行记录器自测；
- 生成新 `run_id`、新证据目录、batch-result、reconciliation；
- 生成 R8 报告。

### 4.2 允许修改（仅 test-only）

| 文件 | 用途 |
|---|---|
| `tests/p2-contract/run-r8.mjs` | 新增：R8 批次编排 |
| `tests/p2-contract/verify-evidence.mjs` | 支持 R8/G5 批次核算 |
| `tests/p2-contract/preflight.mjs` | 允许 R8/G5 用途与 clean-commit 检查 |
| `tests/p2-contract/case-metadata.mjs` | 仅补 R8 所需证据描述；不改 56 项断言 |
| `docs/validation/P2_R8_REPORT.md` | R8 报告 |

不修改：

- 56 项测试行为断言；
- G1/G2/R4/R5/R6/R7 已验收实现与证据；
- JCS、Probe、CAS、Mock Transaction 实现；
- P1/P2 冻结设计；
- `src/`、生产 Provider、`package.json`。

## 5. 批次身份

```text
run_purpose: R8_G5
formal_acceptance: false（G6 前不宣布正式冻结）
test_commit: G4.5 后的干净提交
git_dirty: false
test_files_manifest_sha256: 新批次生成
```

R8 必须满足：

- preflight 的 `git_status_porcelain` 为空；
- `test_commit` 是 G4.5 后的确定提交；
- 证据目录在工作树外或已排除；
- 不与任何旧 `run_id` 混用；
- 不把 G1/G2/R4–R7 的结果拼接为 R8。

## 6. 执行矩阵

### 6.1 原 56 项 P2-C

必须全部执行并逐项记录：

- `case_id`
- `verification_level`
- `claim_scope`
- `observed_test_outcome`
- `result`
- `verification_status`
- `limitations`
- `evidence_paths`

不得强制 56/56 PASS。降级项按实际证据使用：

```text
PASS / VERIFIED
FAIL / NOT_VERIFIED
BLOCKED / NOT_VERIFIED
BLOCKED / DEFERRED
```

### 6.2 P2-R 整改专项

最多 8 项，建议包括：

```text
P2-R-01 证据记录器
P2-R-02 JCS 固定向量
P2-R-03 Probe 过期
P2-R-04 prepared/requested CAS
P2-R-05 Mock Transaction
P2-R-06 逻辑请求结算
P2-R-07 隔离键
P2-R-08 范围/限制字段审计
```

P2-R 不替代对应 P2-C；报告必须分开统计：

```text
P2-C: 56
P2-R: 最多 8
合计: 最多 64，不作为原始 P2-C 通过率
```

实际执行的 P2-R 以当前 `remediation.test.mjs` 覆盖为准（例如 P2-R-03、P2-R-04A/04B、P2-R-05）；P2-R-01/02/08 可由记录器自测、G2 已关闭证据和报告审计覆盖，不强制在 R8 重跑 G2 JCS。报告必须列出实际执行的 P2-R 与未重跑项。

### 6.3 记录器自测

必须运行 `tests/p2-contract/evidence.test.mjs`，保留自测日志。

## 7. 证据要求

```text
<external-evidence-root>/p2-r8-<utc>/
  preflight.json
  environment-evidence.json
  cases.jsonl
  recording-receipts.jsonl
  recording-errors.jsonl
  batch-result.json
  batch-execution.log
  evidence-reconciliation.json
  test-files-manifest-start.json
  test-files-manifest-end.json
  recorder-self-test.log
  r8-run-contract.log
  r8-run-static.log
  r8-run-remediation.log
  SHA256SUMS.txt
```

要求：

- `batch-result.json` 在执行成功后生成并 fsync；
- 目录项 fsync 或明确记录平台不支持；
- `evidence-reconciliation.json` 只读核算；
- manifest start/end 一致；
- 执行退出码、stderr、失败阶段完整保留。

## 8. R8 退出条件

1. G4.5 已完成，worktree clean，`test_commit` 确定；
2. 56 项 P2-C 全部执行，无静默跳过；
3. P2-R 专项执行结果独立列出；
4. 每项有 `result`、`verification_status`、`limitations`；
5. 无未解释的 FAIL；
6. `batch-result` 成功，`reconciliation=VALID`；
7. manifest start/end 一致；
8. 所有执行退出码为 0；
9. 报告明确：R8 不是真实 Provider/网络/SQLite/SIGKILL 验证；
10. 报告不把 56 项 dry-run 或 Mock 结果写成 Provider 已验证；
11. 未修改 P1/P2 冻结设计或生产代码；
12. 独立复核人签字前，G6 不通过。

## 9. 明确不做什么

- 不重跑 G1/G2/R4–R7 已验收批次；
- 不修改 56 项测试行为断言；
- 不修改 JCS、Probe、CAS、Mock Transaction 实现；
- 不修改 P1/P2 冻结设计；
- 不修改 `src/`、生产 Provider；
- 不接真实 Ollama/DeepSeek、真实网络、真实凭据；
- 不做真实 SQLite/WAL、SIGKILL、进程崩溃验证；
- 不进入 G6；
- 不 commit/tag/push，除非 G4.5 单独授权。

## 10. 风险与控制

| 风险 | 控制 |
|---|---|
| dirty worktree 导致批次无效 | 先完成 G4.5；preflight 检查 clean |
| 新旧批次混用 | 新 `run_id`、新证据目录；禁止拼接 |
| 强制 56/56 PASS | 按实际状态记录；允许 NOT_VERIFIED/DEFERRED |
| P2-R 替代 P2-C | 分开统计；P2-R 不替代原用例 |
| CRLF/LF 导致 manifest 差异 | 记录字节哈希与归一化哈希；报告说明 |
| 证据写入工作树 | 外部证据目录或排除路径 |
| 报告过度声明 | 明确 Mock/静态边界；真实环境另立门禁 |

## 11. 授权申请

| 项 | 内容 |
|---|---|
| 申请阶段 | R8（G5） |
| 申请范围 | 56 项 P2-C + 最多 8 项 P2-R + 记录器自测 |
| 申请执行 | 一次 R8 正式批次 |
| 前置 G4.5 | 需单独授权，不自动包含 |
| 是否包含 G6 | 否 |
| 是否包含真实 Provider/网络/SQLite/SIGKILL | 否 |
| 是否修改 56 项断言 | 否 |
| 是否修改生产代码/冻结设计 | 否 |
| 是否 commit/tag/push | 否（G4.5 另行授权） |
| 当前决定 | 有条件批准；G4.5 前不可执行 |
| 申请人 | |
| 申请日期 | |
| 批准决定 | ☐ 批准　☐ 有条件批准　☐ 不批准 |
| 批准人 | |
| 批准日期 | |
| 条件/保留意见 | |

未获得书面批准前：

- 不创建 R8 runner；
- 不修改 `tests/p2-contract/`；
- 不运行 R8 批次；
- 不提交、不打 tag、不推送；
- 不进入 G6。

R8 通过后只进入 G6 独立验收；R8 不自动授权 G6、真实 Provider 或生产实现。
