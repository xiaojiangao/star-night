# P2 Mock/静态验证整改 — G1 独立授权申请

> 日期：2026-11-18
> 状态：**G1 正式验收 PASS / CLOSED（2026-11-18）；G1_SUPPLEMENT VALID；G2 未授权；不包含提交、tag 或远端推送。**
> 依据：`docs/P2_MOCK_VALIDATION_REMEDIATION_PLAN.md` G0 已批准（2026-11-18）
> 范围：仅 R1（preflight / 批次身份 / 环境 / 测试文件哈希）与 R2（证据记录器 / 字段 / 身份保护 / 失败即终止 / 记录器自测）
> 不包含：R3 JCS、R4 Probe、R5 CAS、R6 Mock 事务、R7 范围收窄、R8 正式重跑、G4.5 提交、G5 正式批次

## 0. 正式授权记录

> G1 独立执行授权：有条件批准（2026-11-18）。

批准：

- R1 preflight / 批次身份；
- R2 证据记录器；
- 记录器负向自测；
- 原 56 项证据描述元数据补充；
- 一次 `G1_DRYRUN`。

强制执行条件：

1. `G1_DRYRUN` 不得生成 P2-C 正式 PASS 结论，逐项区分实际测试结果与记录器记录结果。
2. 每条记录必须绑定 `run_id`、`run_purpose`、`formal_acceptance`、`test_commit`、`design_sha256`。
3. 原测试失败必须留下失败证据，禁止因断言异常而漏记。
4. `expected` 与 `actual` 必须来源独立，`actual` 必须来自实际执行。
5. 不得修改原测试行为断言、fixture、被测 Mock 模型及生产代码。
6. 不得修改 P1/P2 冻结设计，不得提交、打 tag、推送。
7. G1 完成后提交专项报告，等待独立验收。

本授权不包含：

- G2～G5；
- JCS / RFC 8785 整改；
- Probe / CAS / Mock Transaction；
- C-44 / C-45 补强；
- 原 56 项行为断言、fixture、被测 Mock 模型修改；
- `src/`、生产 Provider 修改；
- Git commit / tag / push；
- G5 正式批次。

## 1. 申请目的

申请获得 **G1 阶段独立执行授权**：只整改证据基础设施，使后续 P2 Mock/静态验证具备：

- 单一 preflight 生成批次身份；
- 每条用例有完整、不可覆盖、失败即终止的证据记录；
- 记录器自身有负向自测；
- 正式批次与 dry-run 批次有明确区分。

G1 不修复 JCS、不修复状态机、不补 C-52/C-53/C-56、不做正式验收，也不产生可用于最终验收的 56/56 结论。

## 2. G0 授权前提

G0 已批准：

- 整改方案 R1～R8 与 G0～G6 门禁顺序；
- G4.5 test-only 提交准备节点；
- 一次整改、一次正式复验、一次验收；
- P1/P2 冻结设计不变；
- 真实 Provider、真实网络、真实 SIGKILL、P3～P6 不属于本轮。

G0 未批准 G1～G4.5 的代码修改、G5 重跑、提交、tag 或远端推送。本申请是对 G1 的单独授权申请。

## 3. G1 允许范围

### 3.1 R1：preflight 与批次身份

允许新增/修改 test-only preflight，完成：

1. 生成唯一 `run_id`，写入 `preflight.json`。
2. 记录 `run_purpose`：
   - `G1_DRYRUN`：G1 记录器集成验证，不是正式验收；
   - 后续 G5 才允许 `G5_FORMAL`。
3. 从 Git 读取：
   - `test_commit = git rev-parse HEAD`；
   - 分支；
   - `git status --porcelain`；
   - `git_dirty` 标记。
4. 计算并记录：
   - `docs/P2_PROVIDER_CONTRACT_DESIGN.md` 的 SHA-256；
   - 所有 P2 测试文件的 SHA-256；
   - Node、OS、内核、WSL 发行版；
   - 隔离命令与环境清理命令；
   - 开始时间、`executor`。
5. `preflight.json` 只由 preflight 生成；测试代码只能读取，不得自行生成或覆盖 `run_id`、`test_commit`、`design_sha256`。
6. 证据目录放在 Git 工作树之外，或位于明确排除的路径；G1 dry-run 不要求 clean worktree，但必须如实记录 `git_dirty`。

### 3.2 R2：证据记录器

允许修改 `recordCase()` 及测试调用方式，完成：

1. 每条记录必须包含：
   - `case_id`、`run_id`、`run_purpose`、`formal_acceptance`；
   - `design_version`、`design_sha256`、`test_commit`；
   - `environment`、`preconditions`、`steps`、`expected`、`actual`；
   - `observed_test_outcome`、`recording_status`；
   - `result`、`verification_status`、`verification_level`、`claim_scope`；
   - `limitations`、`mock_state_model`、`mock_transaction_model`；
   - `failure_class`、`evidence_paths`、`timestamp`；
   - `executor`、`reviewer`、`review_status`。
2. 保留字段不可被 `meta` 覆盖：
   - `case_id`、`run_id`、`result`、`verification_level`、`claim_scope`、`test_commit`、`verification_status`。
3. 缺少 `P2_PREFLIGHT` 或证据目录时，测试必须失败退出，不得静默跳过。
4. 证据写入失败、目录不可写、字段缺失、重复 `case_id`、非法枚举、`PASS` 但 `verification_status!=VERIFIED`、`executor==reviewer` 时，测试必须失败。
5. 执行阶段：
   - `reviewer = null`；
   - `review_status = PENDING`；
   - 执行者不得自填为复核人。
6. 写后检查：
   - 必须检查写入错误；
   - 如执行 `fsync`，记录并验证返回值；
   - 只做写后可读检查时，报告中只能称“写后完整性检查”，不得称持久化保证。
7. 记录为 append-only；不得修改已写记录或覆盖同 `case_id` 的旧记录。

### 3.3 记录器自测

允许新增 test-only 自测，至少覆盖：

- 缺字段拒绝；
- 保留字段被 `meta` 覆盖拒绝；
- 缺少 preflight/证据目录失败；
- 重复 `case_id` 拒绝；
- 非法 `verification_level` / `claim_scope` / `verification_status` / `review_status` 拒绝；
- `PASS` 但 `verification_status!=VERIFIED` 拒绝；
- `executor==reviewer` 拒绝；
- 证据写入失败时批次失败；
- 测试代码无法覆盖 preflight 的 `run_id` / `test_commit` / `design_sha256`。

### 3.4 G1 dry-run 与测试元数据边界

G1 允许给原 56 项补充**证据描述元数据**，但不得改变测试行为、断言、fixture 或被测 Mock 模型。

元数据规则：

1. `preconditions`：来自该测试实际初始化的 Mock/文件/数据库状态。
2. `steps`：来自该测试实际执行的步骤。
3. `expected`：测试执行前定义的预期，必须描述原测试实际验证的行为；不得根据新设计补写尚未验证的行为。
4. `actual`：测试执行后观察到的结果；不得用预先填写的预期值代替，不得与 `expected` 共用同一来源。
5. `limitations`：该用例不能声称的内容；没有额外限制时写 `none`。
6. `mock_state_model` / `mock_transaction_model`：仅在使用对应 Mock 模型的用例填写；其他用例写 `none`。
7. 为补齐字段可以改测试调用包装和元数据，但不得改断言、fixture、状态机或 Mock 行为。
8. 如果补齐字段必须改变测试行为才能通过，应停止并报告，不得在 G1 内自行扩大范围。

### 3.5 G1 dry-run 结果规则

| 项 | 规则 |
|---|---|
| 批次类型 | `G1_DRYRUN` |
| `run_id` | 由 preflight 单独生成 |
| `formal_acceptance` | `false` |
| 是否正式验收 | 否 |
| 是否可统计为 56 项 PASS | 否 |
| 是否可证明 JCS 正确 | 否 |
| 是否可证明 Probe/CAS/事务正确 | 否 |
| 主要证明目标 | 记录器字段、身份绑定、证据写入、批次完整性、负向拒绝 |

G1 dry-run 的成功定义：

- 56 项测试均完成记录器调用；
- 记录器生成完整、唯一、不可覆盖的证据记录；
- 记录器的负向测试按预期拒绝非法输入；
- `cases.jsonl` 中 `run_purpose=G1_DRYRUN`、`formal_acceptance=false`。

该结果**只证明 G1 记录器集成**，不构成 P2-C 用例验收。TAP 显示 56 项通过，不得在 G1 报告中写成“56/56 PASS / P2 验证通过”。

### 3.6 G1_DRYRUN 逐项结果语义

G1_DRYRUN 必须使用双层记录，避免 `cases.jsonl` 中出现可被误读为 P2-C 正式 PASS 的记录：

| 字段 | G1_DRYRUN 含义 |
|---|---|
| `observed_test_outcome` | 原测试实际执行结果：`PASS` 或 `FAIL` |
| `recording_status` | 记录器是否成功生成并验证证据：`PASS` 或 `FAIL` |
| `result` | P2-C 正式验证结果；G1 阶段统一为 `BLOCKED` |
| `verification_status` | G1 阶段统一为 `NOT_VERIFIED` |
| `run_purpose` | `G1_DRYRUN` |
| `formal_acceptance` | `false` |

示例：原测试实际通过且记录成功：

```text
observed_test_outcome = PASS
recording_status       = PASS
result                 = BLOCKED
verification_status    = NOT_VERIFIED
run_purpose            = G1_DRYRUN
formal_acceptance      = false
```

意思：测试运行了，测试本身通过了，记录器也成功记录了；但这次运行不构成 P2-C 验收。

记录器负向自测可以使用 `PASS`/`VERIFIED`，因为它验证的是记录器自身，不是 P2-C 用例；其 `run_purpose` 必须为 `G1_RECORDER_SELFTEST`，且不得混入 56 项 dry-run 统计。

### 3.7 测试失败与记录失败

原测试失败必须留下证据：

```text
测试初始化
  ↓
执行测试步骤
  ↓
断言失败
  ↓
记录 observed_test_outcome=FAIL
  ↓
保存 actual / 错误分类
  ↓
重新抛出测试错误，使批次失败
```

强制执行：

1. 断言失败不得导致 `recordCase()` 被跳过；
2. 未能取得实际结果时，`actual` 不得伪造；只能记录 `status=FAIL` 和可获得的错误信息；
3. 记录失败必须使整个批次失败；
4. 记录器故障使用 `recording_status=FAIL` / `failure_class=环境限制` 分类，测试失败使用 `observed_test_outcome=FAIL` / `failure_class=测试缺陷` 分类，二者不得混为一谈；
5. 若记录器自身写入失败，测试进程必须返回非 0，且不得生成看似完整的 `cases.jsonl`。

## 4. 允许修改的文件

仅限 test-only 文件和 G1 报告：

| 文件 | 用途 |
|---|---|
| `tests/p2-contract/harness.mjs` | preflight 读取、证据记录器、字段校验 |
| `tests/p2-contract/contract.test.mjs` | 接入记录器、补充证据元数据 |
| `tests/p2-contract/static/scan.test.mjs` | 接入记录器、补充证据元数据 |
| `tests/p2-contract/preflight.mjs` | 新增：批次身份、环境、文件哈希 |
| `tests/p2-contract/evidence.test.mjs` | 新增：记录器负向自测 |
| `docs/validation/P2_G1_EVIDENCE_RECORDER_REPORT.md` | G1 执行后新增的专项报告 |

不得修改：

| 路径 | 原因 |
|---|---|
| `src/**` | 生产代码不在 G1 |
| `docs/P2_PROVIDER_CONTRACT_DESIGN.md` | P2 冻结设计 |
| `docs/REAL_PROVIDER_GATE_DESIGN_v1.md` | P1 冻结设计 |
| `docs/P1_*.md` | P1 冻结基线 |
| `docs/P2_PROVIDER_CONTRACT_FREEZE*.md` | P2 冻结记录 |
| `package.json` / `package-lock.json` | 如确需脚本，另行申请 |

## 5. G1 允许执行

1. 修改上述 test-only 文件。
2. 为原 56 项补充 `preconditions`、`steps`、`expected`、`actual`、`limitations`、`mock_state_model`、`mock_transaction_model` 等证据描述元数据；不得改变测试行为、断言、fixture 或被测 Mock 模型。
3. 创建 preflight，运行记录器自测。
4. 运行一次 **非正式 dry-run**：
   - `run_purpose = G1_DRYRUN`；
   - `formal_acceptance = false`；
   - 可使用 56 项现有测试，验证记录器字段集成；
   - `expected` 在测试前确定，`actual` 由实际执行结果产生，两者不得共用同一来源；
   - 逐项记录 `observed_test_outcome`、`recording_status`；
   - `result=BLOCKED`、`verification_status=NOT_VERIFIED`；
   - 每条记录绑定 `run_id`、`run_purpose`、`formal_acceptance`、`test_commit`、`design_sha256`；
   - 测试失败也必须写入 FAIL 记录并保留错误信息；
   - 不作为 G5 正式批次；
   - 不生成最终验收报告；
   - 不得表述为“56/56 PASS / P2 验证通过”。
5. 生成 G1 报告，列出：
   - 改动文件；
   - 自测结果；
   - dry-run 结果；
   - 证据路径；
   - 未解决问题（JCS、Probe、CAS、Mock 事务仍未整改）；
   - 明确“G1 完成不等于 P2 验证通过”。

## 6. G1 禁止执行

- 不修改 JCS、`CircuitBreaker`、`TurnState`、Mock Transaction 行为；
- 不修改原 56 项测试的行为断言、fixture 或被测 Mock 模型；
- 不补 C-52/C-53/C-56/C-44/C-45；
- 不修改 `src/` 或生产 Provider/Adapter/ModelRouter；
- 不修改 P1/P2 冻结设计；
- 不提交、不创建 tag、不推送远端；
- 不运行 G5 正式批次；
- 不使用真实 Ollama/DeepSeek、真实网络、真实凭据；
- 不做真实 SIGKILL/DB 事务验证；
- 不启动 P3～P6；
- 不把 G1 dry-run 当作验收证据；
- 不把 G1 dry-run 统计为 56 项正式 PASS；
- 不在 G1 内进入 G2；G2 需独立授权申请。

## 7. 预期证据

G1 证据根目录建议放在 Git 工作树之外：

```text
<external-evidence-root>/p2-g1-dryrun-<utc-timestamp>/
  preflight.json
  cases.jsonl
  recorder-self-test.log
  dry-run.log
  hashes.sha256
  diff-stat.txt
  G1_REPORT.md
```

`preflight.json` 至少包含：

```text
run_id
run_purpose
formal_acceptance=false
test_commit
git_branch
git_status_porcelain
git_dirty
design_version
design_sha256
test_files[{path,sha256}]（按 path 排序）
test_files_manifest_sha256
environment{os,kernel,node,distro,isolation,env_clean}
started_at
executor
```

## 8. G1 退出条件

G1 完成必须同时满足：

1. 记录器自测全部 PASS；
2. 56 项 dry-run 均完成记录器调用，不使用旧记录器、不静默跳过、不出现字段缺失；
3. 56 项 dry-run 只补充证据描述元数据，未修改行为断言、fixture 或被测 Mock 模型；
4. `expected` 在测试前确定，`actual` 来自实际执行；两者未共用同一来源，未用预期值代替实际值；
5. `run_id` / `run_purpose` / `formal_acceptance` / `test_commit` / `design_sha256` 只能来自 preflight；
6. 每条记录绑定上述批次身份字段，且保留字段不可被 `meta` 覆盖；
7. 缺 preflight/目录、写入失败、重复 case_id、非法枚举均使批次失败；
8. 56 项 dry-run 记录全部满足：
   - `result=BLOCKED`；
   - `verification_status=NOT_VERIFIED`；
   - 逐项有 `observed_test_outcome` 和 `recording_status`；
9. 原测试失败时保留了 FAIL 记录和可获得的错误信息；没有因断言异常而漏记；
10. `executor` 与 `reviewer` 未混用，执行阶段 `review_status=PENDING`；
11. 证据写入失败不会产生看似完整的报告；
12. `preflight.json` 与 `cases.jsonl` 均为 `run_purpose=G1_DRYRUN`、`formal_acceptance=false`；
13. `git diff` 仅限 §4 允许文件；
14. G1 报告明确写出“JCS/Probe/CAS/Mock 事务仍待 G2/G3，不是 P2 验收”；
15. G1 报告不把 TAP 的 56 项通过写成“56/56 PASS / P2 验证通过”。

## 9. G1 完成后的决策

G1 完成后只进入 G2 的独立授权申请，不自动进入 G2。

需要单独确认：

- 记录器是否真的可靠；
- 56 项 dry-run 是否只是“记录器集成通过”，而不是契约验证通过；
- 是否有字段被默认值掩盖；
- 是否有测试仍在自证。

G2 只处理 R3 JCS，不得在 G1 顺手修改 JCS 或状态机。

## 10. 风险与控制

| 风险 | 控制 |
|---|---|
| 为 56 项补字段导致大范围改动 | 只改 test-only 包装器和元数据；不改变测试语义 |
| 为了让 dry-run 通过而改断言/状态机 | 断言、fixture、Mock 行为冻结；发现必须改行为时停止并报告 |
| `actual` 被预先填成 `expected` | 执行后生成 `actual`；自测/审查检查来源不同 |
| 断言失败导致漏记 | `runCase` 在 catch 中先记录 FAIL 再重抛；记录器失败使批次失败 |
| 记录器失败被吞掉 | 所有记录错误抛出并使测试失败；自测覆盖 |
| dry-run 被误认为正式批次 | `run_purpose=G1_DRYRUN`、`formal_acceptance=false`、`result=BLOCKED`、`verification_status=NOT_VERIFIED`；报告显式标注 |
| preflight 身份被测试覆盖 | 保留字段拒绝覆盖；自测验证 |
| 顺手修改 JCS/状态机 | G1 文件白名单；`git diff` 审核；禁止改行为 |
| 证据写入工作树导致脏状态 | 外部证据根目录；G5 前 clean commit |

## 11. 授权申请

| 项 | 内容 |
|---|---|
| 申请阶段 | G1 |
| 申请范围 | R1 preflight/批次身份；R2 证据记录器与自测 |
| 申请执行 | test-only 修改 + 非正式 G1 dry-run |
| 是否包含提交 | 否 |
| 是否包含 G5 正式重跑 | 否 |
| 是否包含 JCS/状态机整改 | 否 |
| 是否包含生产代码 | 否 |
| 是否包含真实 Provider/网络/SIGKILL | 否 |
| 是否可统计为 56 项正式 PASS | 否 |
| dry-run 用途 | 仅证明记录器集成 |
| 申请人 | |
| 申请日期 | |
| 批准决定 | ☐ 批准　☐ 有条件批准　☐ 不批准 |
| 批准人 | |
| 批准日期 | |
| 条件/保留意见 | |

未获得书面批准前：

- 不修改 `tests/p2-contract/`；
- 不创建 preflight；
- 不运行 G1 dry-run；
- 不提交、不打 tag、不推送。

## 12. G1 执行记录（2026-11-18）

| 项 | 值 |
|---|---|
| 执行状态 | G1 dry-run 完成，待独立验收 |
| `run_id` | `p2-g1_dryrun-2026-11-18T03-19-57-006Z-e15f96` |
| `run_purpose` | `G1_DRYRUN` |
| `formal_acceptance` | `false` |
| 记录器自测 | 13/13 PASS |
| 56 项 dry-run | 56/56 完成记录器调用；observed PASS 56；result=BLOCKED 56；verification_status=NOT_VERIFIED 56 |
| 全量回归 | `npm test` 622/622；`test:docs` 21/21；`arch:lint` PASS |
| 证据目录 | `artifacts/p2-g1-dryrun-20261118-win-r2/` |
| 专项报告 | `docs/validation/P2_G1_EVIDENCE_RECORDER_REPORT.md` |
| reviewer | 待指定 |
| review_status | `PENDING` |

G1 完成不自动授权 G2。G2 需独立授权申请。

## 13. G1 正式验收结论（2026-11-18）

G1 正式验收：**PASS / CLOSED**。

| 分项 | 结论 | 依据 |
|---|---|---|
| R1 批次身份 | PASS | Git、设计文件、测试文件哈希和批次绑定一致 |
| R1 环境证据 | CLOSED | 实际测试进程 netns 与 host netns 不同；环境清理键名证据完整 |
| R2 字段与身份保护 | PASS | 字段完整、身份不可覆盖、重复 ID 拒绝 |
| R2 双层结果与失败记录 | PASS | 测试失败先记录再抛出；G1_SUPPLEMENT 统一 BLOCKED/NOT_VERIFIED |
| R2 写入状态一致性 | CLOSED | case PENDING → fsync → receipt PASS → fsync → batch-result → 核算 VALID |
| R2 写入失败自测 | PASS | 17/17，覆盖 case_write / case_fsync / receipt_write / receipt_fsync |

补充批次：

```text
run_id: p2-g1_supplement-2026-11-18T05-33-08-879Z-bc2a48
execution_status: SUCCESS
reconciliation: VALID
```

正式验收记录：

```text
docs/P2_G1_ACCEPTANCE_RECORD.md
```

补充批次报告：

```text
docs/validation/P2_G1_SUPPLEMENT_REPORT.md
```

边界：

- G1 PASS 不等于原 56 项 P2-C 通过；
- G1 PASS 不等于 Provider Contract 已验证；
- G2、JCS、Probe、CAS、Mock Transaction 仍未授权；
- 真实 Provider、网络、凭据仍未授权；
- 旧 G1_DRYRUN 和失败尝试保留，不修改、不补写。
