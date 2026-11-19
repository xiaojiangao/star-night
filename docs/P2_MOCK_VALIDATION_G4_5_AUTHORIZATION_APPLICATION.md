# P2 G4.5 test-only 提交准备授权申请

> 日期：2026-11-19
> 状态：**G4.5 已授权实施；本次提交完成后形成 R8 唯一基线；R8 仍未执行；不 tag、不 push。**
> 依据：
> - `docs/P2_MOCK_VALIDATION_REMEDIATION_PLAN.md` G4.5
> - `docs/P2_MOCK_VALIDATION_R8_AUTHORIZATION_APPLICATION.md`（R8 有条件批准，待 G4.5）
> - `docs/HANDOFF_P2_20261119.md`
> 目的：在 R8 执行前，把 R8 所需 test-only 代码和验证文档固定到一个确定提交

## 1. 当前状态

| 项 | 状态 |
|---|---|
| G1 / G2 | PASS / CLOSED |
| R4 / R5 / R6 / R7 | PASS / CLOSED |
| R8 | 有条件批准，待 G4.5 前置条件 |
| G4.5 | **已授权实施；本次提交为 R8 基线** |
| G5 | 等待 R8 执行 |
| G6 | 未授权 |
| 真实 Provider / 网络 / SQLite / SIGKILL | 未授权 |
| P1/P2 冻结设计 | 保持不变 |

R8 不能在 dirty worktree 上执行。G4.5 只准备和提交 R8 的执行基线，不运行 R8。

## 2. 申请目的

申请获得 **G4.5 test-only 提交准备** 授权：

1. 完成 R8 runner、核算器、preflight 的必要修改；
2. 审查变更范围，确认不修改 56 项断言、不修改生产代码/冻结设计；
3. 运行 test-only 回归与自测；
4. 提交一个确定的 test-only 基线 commit；
5. 提交后确认 worktree clean，并记录 commit hash。

G4.5 完成不等于 R8 执行授权；R8 仍需按 R8 授权流程启动。

本次 G4.5 提交即：`R8_BASELINE_COMMIT = 本提交`。提交 hash、测试文件 manifest 与 clean worktree 证明在提交后记录。

## 3. 精确文件清单

### 3.1 计划新增

| 文件 | 变更 | 用途 |
|---|---|---|
| `tests/p2-contract/run-r8.mjs` | 新增 | R8 批次编排：preflight、56 项、P2-R、记录器自测、batch-result、reconciliation |
| `tests/p2-contract/r8-runner.test.mjs` | 新增（建议） | 对 runner 的纯函数/失败分支做 test-only 自测，不产生 R8 正式批次 |
| `docs/validation/P2_R8_REPORT_TEMPLATE.md` | 新增 | R8 报告固定结构；不含 R8 结果，不预填 PASS |

### 3.2 计划修改

| 文件 | 变更 | 不允许的变更 |
|---|---|---|
| `tests/p2-contract/preflight.mjs` | 允许 `R8_G5`；增加 clean-commit 断言、`R8_BASELINE_COMMIT`、字节/归一化 manifest 哈希 | 不改变 G1–G4 既有用途语义 |
| `tests/p2-contract/verify-evidence.mjs` | 支持 `R8_G5`；校验 56 项与 P2-R 分开统计、clean commit、manifest、batch-result | 不放松既有 G1–G4 校验 |
| `tests/p2-contract/case-metadata.mjs` | **默认不修改**；仅在 R8 runner 发现缺少证据字段时补充 metadata | 不修改任何测试断言、不断言 56 项行为 |
| `docs/validation/P2_R8_REPORT.md` | **不在 G4.5 创建**；R8 执行后生成 | 不预填 R8 结果 |

### 3.3 不修改

```text
tests/p2-contract/contract.test.mjs 的 56 项行为断言
tests/p2-contract/static/scan.test.mjs 的 5 项行为断言
G1/G2/R4/R5/R6/R7 已验收实现与证据
JCS / Probe / CAS / Mock Transaction 实现
P1/P2 冻结设计
src/
package.json / package-lock.json
```

如确实必须修改 `case-metadata.mjs` 或任何现有测试文件，应在 G4.5 审查中单独列出，不得静默扩大。

### 3.4 具体 diff 文件清单

G4.5 审查必须逐文件确认以下 diff；未列出的文件不得进入提交。

| 文件 | 变更类型 | 具体 diff 范围 | 不变式 |
|---|---|---|---|
| `tests/p2-contract/run-r8.mjs` | 新增 | CLI 参数；clean-commit preflight；`R8_BASELINE_COMMIT` 校验；依次运行 evidence/jcs/remediation/contract/static；56 与 P2-R 分开计数；batch-result；只读核算；退出码 | 不修改任何测试断言；不修复失败项后重试 |
| `tests/p2-contract/r8-runner.test.mjs` | 新增 | 参数校验、clean commit 拒绝、子测试失败不生成 batch-result、56/P2-R 分开计数、reconciliation 非 VALID 时退出非 0 | 不产生 R8 正式批次 |
| `tests/p2-contract/preflight.mjs` | 修改 | 允许 `R8_G5`；增加 `require_clean`、`R8_BASELINE_COMMIT`、`git_dirty=false` 检查；增加字节与归一化 manifest 哈希 | 不改变 G1–G4 既有用途语义 |
| `tests/p2-contract/verify-evidence.mjs` | 修改 | 支持 `R8_G5`；校验 56/P2-R 分开计数、clean commit、baseline commit、manifest、batch-result、status 语义 | 不放松 G1–G4 校验；不把 NOT_VERIFIED/DEFERRED 算作 PASS |
| `tests/p2-contract/case-metadata.mjs` | 计划无 diff | 默认不修改；如 R8 runner 发现缺少证据字段，仅补 metadata，单独列出 | 不修改 56 项断言、不断言行为 |
| `docs/validation/P2_R8_REPORT_TEMPLATE.md` | 新增 | 固定章节：批次身份、56/P2-R 分列、状态表、证据、限制、核算 | 不含结果、不预填 PASS |
| `docs/P2_MOCK_VALIDATION_G4_5_AUTHORIZATION_APPLICATION.md` | 新增 | 本申请 | 不改变测试 |
| `docs/P2_MOCK_VALIDATION_R8_AUTHORIZATION_APPLICATION.md` | 已有/更新 | 记录 R8 有条件批准与 G4.5 前置 | 不改变测试 |

### 3.5 R8 唯一执行基线

G4.5 提交完成后：

```text
R8_BASELINE_COMMIT = G4.5 的确定 commit
```

R8 开始时必须：

- HEAD 等于 `R8_BASELINE_COMMIT`；
- `git_status_porcelain` 为空；
- 测试文件 manifest 与 G4.5 记录一致；
- P1/P2 冻结文件 SHA-256 与冻结基线一致；
- R8 期间不得修改 runner、verifier、preflight、metadata 或任何测试文件。

G4.5 提交是 R8 的**唯一执行基线**；R8 不接受“运行前临时修一下”的变更。

## 4. R8 runner 设计约束

`run-r8.mjs` 必须：

1. 要求 `run_purpose=R8_G5`；
2. 要求 `formal_acceptance=false`；
3. 要求 preflight 的 `git_dirty=false`；
4. 要求 HEAD 等于 `R8_BASELINE_COMMIT`（由 G4.5 提交生成）；
5. 记录 56 项 P2-C 与 P2-R 分开计数；
6. 不修改测试文件、metadata 或断言；
7. 任一子测试失败：保留原始证据，批次失败，不在同一批次中修复重试；
8. 全部成功后才生成 `batch-result.json`；
9. 运行只读核算器；只有 `VALID` 才返回 0；
10. 生成 `P2_R8_REPORT.md` 之外的证据都在工作树外或已排除目录。

建议执行顺序：

```text
preflight（clean commit）
  → evidence.test.mjs（记录器自测，不产生 P2-C/P2-R）
  → remediation.test.mjs（P2-R）
  → contract.test.mjs（56 项）
  → static/scan.test.mjs
  → manifest end 比较
  → batch-result
  → verify-evidence
  → exit 0 仅当 reconciliation=VALID
```

### 4.1 单次、只读工作树批次

R8 只允许一次正式批次：

- 运行前确认 HEAD、clean worktree、冻结基线、manifest、证据目录；
- 运行期间不修改测试、metadata、断言或任何受版本控制文件；
- 出现失败时保留原始批次和失败证据，停止并报告；
- 不在同一批次中修复失败项后重试；
- 失败批次不覆盖、不删除、不改写。

### 4.2 正式批次 vs 正式验收

```text
R8_G5 + formal_acceptance=false
```

表示按冻结流程运行、具备完整证据的独立批次，不代表：

- G6 已通过；
- P2-C 全部通过；
- 真实 Provider 已验证；
- P2 Mock/静态已最终冻结。

56 项必须逐项真实记录：

```text
PASS / VERIFIED
FAIL / NOT_VERIFIED
BLOCKED / NOT_VERIFIED
BLOCKED / DEFERRED
```

不得为了满足验收而统一提升状态。

## 5. 提交边界

G4.5 提交只允许包含：

```text
tests/p2-contract/**
docs/P2_MOCK_VALIDATION_G4_5_AUTHORIZATION_APPLICATION.md
docs/P2_MOCK_VALIDATION_R8_AUTHORIZATION_APPLICATION.md
docs/validation/P2_R8_REPORT_TEMPLATE.md
docs/HANDOFF_P2_20261119.md
```

不允许包含：

```text
artifacts/**
src/**
docs/P2_PROVIDER_CONTRACT_DESIGN.md
docs/REAL_PROVIDER_GATE_DESIGN_v1.md
docs/P1_*.md
docs/P2_PROVIDER_CONTRACT_FREEZE*.md
package.json / package-lock.json
```

提交后必须：

- `git status --porcelain` 为空；
- 记录 `R8_BASELINE_COMMIT`；
- 记录测试文件 manifest；
- 确认 P1/P2 冻结文件未变；
- 不 tag、不 push，除非另行授权。

## 6. G4.5 验证

提交前运行：

```bash
npm test                      # 622/622
npm run test:docs             # 21/21
npm run arch:lint             # PASS
node --no-warnings --test --test-concurrency=1 tests/p2-contract/evidence.test.mjs
node --no-warnings --test --test-concurrency=1 tests/p2-contract/r8-runner.test.mjs
```

不运行正式 R8 批次；不生成 R8 证据目录。

## 7. 退出条件

1. 文件清单与 §3 一致，无未审查变更；
2. 56 项断言未修改；
3. R8 runner / verifier / preflight 的 test-only 回归通过；
4. `npm test`、`test:docs`、`arch:lint` 通过；
5. 提交只含 test-only 与授权/验证文档；
6. worktree clean；
7. `R8_BASELINE_COMMIT` 与测试文件 manifest 已记录；
8. P1/P2 冻结文件未改；
9. 未运行 R8 批次、未打 tag、未推送。

## 8. 风险与控制

| 风险 | 控制 |
|---|---|
| G4.5 借机修改 56 项断言 | 文件白名单；逐文件 diff 审查；禁止修改 contract/static 断言 |
| R8 执行时再改测试 | R8 只读；preflight 校验 HEAD 与 clean |
| CRLF/LF 导致 manifest 漂移 | 记录字节哈希与归一化哈希；报告说明 |
| 提交混入 artifacts | 明确排除；提交前 `git status` 审查 |
| G4.5 被误认为 R8 执行授权 | 状态表与授权表分开；R8 仍需单独启动 |
| G4.5 被误认为 G6 | G6 仍关闭 |

## 9. 授权申请

| 项 | 内容 |
|---|---|
| 申请阶段 | G4.5 |
| 申请范围 | R8 所需 test-only 代码与验证文档 |
| 是否允许修改 tests | 是，仅 §3 清单 |
| 是否允许本地 commit | 是，仅 test-only 基线 |
| 是否允许 tag/push | 否 |
| 是否运行 R8 批次 | 否 |
| 是否修改生产代码/冻结设计 | 否 |
| 是否包含 G6 | 否 |
| 申请人 | |
| 申请日期 | |
| 批准决定 | ☐ 批准　☐ 有条件批准　☐ 不批准 |
| 批准人 | |
| 批准日期 | |
| 条件/保留意见 | |

未获得书面批准前：

- 不创建 `run-r8.mjs`；
- 不修改 `preflight.mjs` / `verify-evidence.mjs` / `case-metadata.mjs`；
- 不提交；
- 不打 tag、不推送；
- 不运行 R8；
- 不进入 G6。

G4.5 完成后，R8 授权才生效；R8 通过后仍需 G6 独立验收。
