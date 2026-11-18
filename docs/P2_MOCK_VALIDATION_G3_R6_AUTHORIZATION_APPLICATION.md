# P2 G3 R6 独立授权申请 — Mock Transaction 原子提交

> 日期：2026-11-19
> 状态：**R6 PASS / CLOSED（2026-11-19）；R7 / R8 / G3 整体未授权；不包含提交、tag、推送或 G5。**
> 依据：
> - `docs/P2_MOCK_VALIDATION_REMEDIATION_PLAN.md` §9（R6）
> - `docs/P2_G3_R5_ACCEPTANCE_RECORD.md`（R5 补强 PASS / CLOSED）
> - `docs/P2_MOCK_VALIDATION_G3_AUTHORIZATION_APPLICATION.md`（G3 分阶段授权）
> 前置门禁：R5 PASS / CLOSED（已满足）

## 0. 当前状态

| 项 | 状态 |
|---|---|
| R4 | PASS / CLOSED |
| R5 | PASS / CLOSED（补强） |
| R6 Mock Transaction | **未授权；本申请为本阶段唯一请求** |
| R7 / R8 | 未授权 |
| G3 整体 | 未完成 |
| G5 / commit / tag / push | 未授权 |
| 真实 Provider / 网络 / 凭据 / SIGKILL / SQLite | 未授权 |
| P1 / P2 冻结设计 | 保持不变 |

R5 PASS 不构成 R6 执行授权；本申请不修改 R4/R5 已验收实现、证据或报告。

## 1. 申请目的

申请获得 **R6 单项执行授权**：

> 在 test-only Mock Transaction 模型中验证 ToolCall receipt 与 `toolcalls_persisted` 状态的 all-or-nothing 提交语义，包括中途失败回滚、既有 receipt 识别、重复请求去重，以及事务失败与证据记录失败的区分。

R6 只证明参考事务模型；不证明真实 SQLite 事务、WAL、锁竞争、进程崩溃或断电恢复。

## 2. 当前问题

当前 `TurnState.persistToolCalls(calls, receipt)`：

```js
persistToolCalls(calls, receipt) {
  if (this.state !== 'response_persisted') fail('TURN_STATE_INVALID', 'response not persisted');
  receipt(calls);
  this.toolCalls = calls;
  this.state = 'toolcalls_persisted';
}
```

C-56 只验证：回调抛异常后内存状态仍为 `response_persisted`。

没有证明：

- 所有 ToolCall receipt 与状态标记在同一事务边界提交；
- 任一写入失败时全部回滚；
- 不会出现部分 ToolCall 已落库、状态未落库；
- 不会出现状态已落库、ToolCall 缺失；
- 提交后能准确识别既有 receipt；
- 重复请求不会重复派发或重复结算；
- 事务失败与证据记录失败在报告中可区分。

## 3. R6 允许范围

仅限 test-only：

1. 在 `tests/p2-contract/harness.mjs` 中新增显式 Mock 事务模型，至少包含：

```text
begin()
insertToolCall(call)
markToolCallsPersisted()
commit()
rollback()
snapshot()
hasReceipt(receiptId)
```

2. 事务模型要求：

- `begin()` 创建独立事务；
- `insertToolCall()` 写入暂存区，不直接进入已提交快照；
- `markToolCallsPersisted()` 暂存状态标记；
- `commit()` 原子应用全部暂存内容；
- `rollback()` 丢弃全部暂存内容；
- `snapshot()` 返回 `{ state, toolCalls, receipts, committed, batchId }`；
- `hasReceipt(receiptId)` 用于识别既有 receipt；
- 支持测试注入失败点（例如 `insert:<index>`、`mark_persisted`、`commit`）；
- 重复提交同一 batch / receipt 集合时返回 `{ duplicate: true }`，不追加第二套记录。

3. 新增 `P2-R-05`，覆盖成功、回滚、既有 receipt、重复提交与失败分类。
4. C-56 保持原样，只做回归，不修改断言。

## 4. P2-R-05 测试要求

### 4.1 全部成功

```text
begin()
insertToolCall(call-1..call-N)
markToolCallsPersisted()
commit()
```

断言：

- `snapshot()` 同时可见 N 个 ToolCall 与 `state=toolcalls_persisted`；
- `receipts.length === N`；
- `committed === true`；
- 不存在“只有 ToolCall、没有状态”或“只有状态、没有 ToolCall”的中间快照。

### 4.2 中途写入失败

分别覆盖：

```text
第 k 个 insertToolCall 失败
markToolCallsPersisted 失败
commit 失败
```

断言：

- 失败返回明确阶段，例如 `{ ok: false, stage: 'insert:2', rolledBack: true }`；
- `snapshot()` 无部分 ToolCall、无部分状态；
- 状态仍为 `response_persisted`；
- 无新增 receipt；
- 回滚后再次开始事务不会继承上一次暂存内容。

### 4.3 既有 receipt 识别

- 提交成功后 `hasReceipt(receiptId)` 为 true；
- 未知 receipt ID 为 false；
- 既有 receipt 可被准确识别，不依赖重新派发或重算。

### 4.4 重复请求与身份冲突

判重条件固定为 **`batchId` + 完整 receipt 集合**（receiptId 与 toolCallId 绑定）：

- 同一 `batchId`、同一 receipt 集合再次提交 → `{ duplicate: true }`；
- `snapshot()` 的 ToolCall 数、receipt 数、状态不变；
- 同一 `batchId`、不同 receipt 集合 → 拒绝，不得误判为 duplicate；
- 已存在 receipt 重新绑定到不同 ToolCall → 拒绝；
- duplicate 不得增加 ToolCall 数、receipt 数或改变状态。

证明范围限定为：**不产生第二套持久化记录，不重复结算事务状态**。R6 不提供 dispatch / settlement 计数器，因此不声称“不重复派发”已被验证。

### 4.5 事务失败与证据记录失败区分

R6 必须明确：

- **事务失败**：Mock 事务返回 `ok:false` / `stage` / `rolledBack`；测试将其作为预期行为断言，`observed_test_outcome=PASS`；
- **证据记录失败**：仍然由 G1 记录器负责；写入/ fsync 失败会使批次失败，`recording_status=FAIL`，不得被解释为事务成功或 P2-R-05 PASS；
- R6 不注入记录器故障；记录器负向自测继续由 `evidence.test.mjs` 17 项覆盖；
- R6 报告中必须分开写“事务失败证据”和“记录失败证据”，不得混为一类。

### 4.6 边界

- 只验证 Mock 快照，不宣称真实 DB 恢复；
- 真实 SQLite 事务、WAL、锁竞争、进程崩溃、断电恢复保持 `NOT_VERIFIED` / `DEFERRED`。

## 5. 结果语义

| 字段 | 值 |
|---|---|
| `run_purpose` | `G3_DRYRUN` |
| `formal_acceptance` | `false` |
| `result` | `BLOCKED` |
| `verification_status` | `NOT_VERIFIED` |
| `claim_scope` | `mock_behavior` |
| `mock_state_model` | `TurnState response_persisted -> toolcalls_persisted in-memory model` |
| `mock_transaction_model` | `explicit begin/insert/mark/commit/rollback/snapshot reference transaction model` |

P2-R-05 不计入原 56 项 P2-C 统计，不改变 C-56 的状态。

## 6. 验收标准

1. 全部成功时 ToolCall 与状态在同一提交快照中可见；
2. `insert:k` 失败时完整回滚，无部分 ToolCall 或部分状态；
3. `mark_persisted` 失败时完整回滚；
4. `commit` 失败时完整回滚；
5. 提交成功后 `hasReceipt()` 能准确识别既有 receipt；
6. 同一 `batchId` + 同一 receipt 集合重复提交返回 `duplicate:true`，无第二套记录、无重复结算；
7. 同一 `batchId` + 不同 receipt 集合被拒绝；既有 receipt 不得重新绑定到不同 ToolCall；
8. 事务失败证据与证据记录失败在报告中明确区分；
9. 不声称“不重复派发”已验证，只声明不重复持久化与事务结算；
10. C-56 原断言回归 PASS；
11. 证据批次 `G3_DRYRUN` 满足持久化、fsync、reconciliation 与退出码要求；
12. 报告写明 `mock_transaction_model` 及不包含的真实数据库范围。

## 7. 允许修改的文件

| 文件 | 用途 |
|---|---|
| `tests/p2-contract/harness.mjs` | 新增 test-only Mock Transaction 模型与失败注入 |
| `tests/p2-contract/remediation.test.mjs` | 新增 P2-R-05 |
| `tests/p2-contract/run-remediation.mjs` | 仅在必要时调整测试目标；不改变证据协议 |
| `docs/validation/P2_G3_R6_REPORT.md` | 新增：R6 专项报告 |
| `docs/P2_MOCK_VALIDATION_G3_R6_AUTHORIZATION_APPLICATION.md` | 本申请与执行记录 |

不需要修改：

- `preflight.mjs` / `verify-evidence.mjs`（`G3_DRYRUN` 已支持）；
- `contract.test.mjs` / `case-metadata.mjs`（C-56 只回归）；
- P1/P2 冻结设计、`src/`、`package.json`；
- R4/R5 已验收实现与证据、G1/G2 证据。

## 8. 禁止执行

- 不修改 P1/P2 冻结设计；
- 不修改 R5 的 grant 机制、CAS 状态转换或 C-56 断言；
- 不运行 R7 / R8 或 G3 整体验收；
- 不实施 G4 / G5 / G6；
- 不修改生产代码、Provider / Adapter / ModelRouter；
- 不使用真实 Ollama / DeepSeek、真实网络、真实凭据；
- 不做真实 SQLite 事务/WAL/锁竞争、真实进程崩溃或 SIGKILL；
- 不把 Mock 事务宣称为真实 DB 事务；
- 不 commit、不 tag、不 push。

## 9. 停止条件

出现以下任一情况，立即停止 R6 并保留失败证据：

1. C-56 回归失败；
2. 必须修改 P1/P2 冻结设计才能通过；
3. 必须修改 C-56 断言语义；
4. 需要真实 SQLite/WAL/锁竞争/进程崩溃才能证明目标；
5. 证据持久化失败、reconciliation 非 VALID、退出码非 0；
6. 事务失败与证据记录失败无法在报告中明确区分；
7. 发现契约缺陷或设计冲突。

停止后只报告失败项与选项，不自行修改冻结设计、不手工补结果、不开启无边界的重复整改。

## 10. 风险与控制

| 风险 | 控制 |
|---|---|
| 把 Mock 事务写成真实 DB 事务 | 报告限定参考事务模型；真实 DB/WAL/崩溃仍为未验证 |
| 部分 ToolCall 或部分状态残留 | 暂存区 + commit 原子应用 + rollback 丢弃；逐项断言快照 |
| 重复提交产生第二套记录 | batch/receipt 去重；`duplicate:true`；计数不变 |
| 既有 receipt 无法识别 | `hasReceipt(receiptId)` 与快照断言 |
| 事务失败被误写成记录失败或反之 | 报告分列两类证据；记录器自测独立 |
| 借 R6 修改 C-56 或 R5 | 文件白名单；C-56 只回归；R5 不改 |
| 证据批次复用 | 新 `run_id`、新目录、新 manifest、新 receipt |

## 11. 授权申请（R6）

| 项 | 内容 |
|---|---|
| 申请阶段 | G3 / R6 |
| 申请范围 | Mock Transaction 的 ToolCall receipt 与状态原子提交、回滚、去重与失败区分 |
| 申请执行 | test-only 修改 + P2-R-05 + 一次 `G3_DRYRUN` 证据批次 |
| 前置门禁 | R5 PASS / CLOSED（已满足） |
| 是否包含 R7 / R8 | 否 |
| 是否包含 G3 整体验收 | 否 |
| 是否包含提交 | 否 |
| 是否包含生产代码/真实 Provider/SIGKILL/SQLite | 否 |
| 是否可统计为 P2-C 正式 PASS | 否 |
| 申请人 | |
| 申请日期 | |
| 批准决定 | ☑ 有条件批准（仅 R6） |
| 批准人 | 项目负责人 |
| 批准日期 | 2026-11-19 |
| 条件/保留意见 | 见 §11.1 三个事务语义约束 |

### 11.1 正式授权记录（2026-11-19）

批准 R6 test-only Mock Transaction 实施与一次新的 `G3_DRYRUN` 批次。

**三个事务语义约束：**

1. **原子性边界**
   - `begin()` 创建独立事务，不得直接修改已提交快照；
   - `insertToolCall()` / `markToolCallsPersisted()` 只修改当前事务暂存内容；
   - `commit()` 只有全部校验成功后才一次性替换已提交快照；
   - commit 失败时，已提交快照必须逐字段不变；
   - `rollback()` 只清理暂存事务，不得删除此前已成功提交的记录；
   - 每种失败点保存提交前快照，并断言 `snapshot_after_failure` 与 `snapshot_before_begin` 按字段和内容相等。

2. **receipt / batch 幂等身份**
   - `batchId` 是事务所属批次身份；
   - 判重条件为 `batchId` + 完整 receipt 集合（含 receiptId 与 toolCallId 绑定）；
   - 同一 `batchId`、同一 receipt 集合重复提交 → `duplicate: true`；
   - 同一 `batchId`、不同 receipt 集合 → 拒绝，不得误判为 duplicate；
   - 已存在 receipt 不得重新绑定到不同 ToolCall；
   - duplicate 不得增加 ToolCall 数、receipt 数或改变状态。

3. **收窄“无重复派发/结算”的证明范围**
   - 本次 Mock Transaction 不提供 dispatch / settlement 计数器；
   - 验收声明限定为“重复提交不产生第二套持久化记录，不重复结算事务状态”；
   - 不声称已验证“不重复派发”；
   - 不为该额外声明扩展测试模型。

**批准范围：**

| 项 | 决定 |
|---|---|
| Mock Transaction | 批准 |
| begin / insertToolCall / markToolCallsPersisted / commit / rollback | 批准 |
| 暂存区与原子提交 | 批准 |
| insert / mark / commit 失败注入 | 批准 |
| receipt 查询与重复提交识别 | 批准 |
| P2-R-05 | 批准，1 Case / 1 receipt |
| C-56 | 只做原断言回归，不得修改 |
| R7 / R8 / G3 整体 | 未授权 |
| Commit / Tag / Push | 未授权 |

未获得书面批准前：

- 不修改 `tests/p2-contract/` 中的 R6 相关实现；
- 不新增 P2-R-05；
- 不运行 R6 `G3_DRYRUN`；
- 不提交、不打 tag、不推送。

## 12. 执行记录

> 待 R6 授权批准后填写。

| 项 | 值 |
|---|---|
| 执行状态 | **R6 PASS / CLOSED（2026-11-19）** |
| 补强申请 | `docs/P2_MOCK_VALIDATION_G3_R6_SUPPLEMENT_AUTHORIZATION_APPLICATION.md` |
| 补强批次 `run_id` | `p2-g3_dryrun-2026-11-18T16-21-16-108Z-29c49f` |
| 补强报告 | `docs/validation/P2_G3_R6_SUPPLEMENT_REPORT.md` |
| `run_id` | `p2-g3_dryrun-2026-11-18T16-10-39-552Z-527e6a` |
| `run_purpose` | `G3_DRYRUN` |
| `formal_acceptance` | `false` |
| P2-R-05 | PASS；`BLOCKED / NOT_VERIFIED` |
| C-56 回归 | PASS（断言未修改） |
| 记录器自测 | 17/17 PASS |
| 证据核算 | `VALID`，0 errors；1 case / 1 receipt |
| fsync / 退出码 | `batch_result=true`、`evidence_directory=true` / 0 |
| 证据目录（原生） | `/root/p2-evidence/p2-g3-r6-dryrun-linux-20261118T161038Z/` |
| 证据目录（交付副本） | `artifacts/p2-g3-r6-dryrun-linux-20261118T161038Z/` |
| 全量回归 | `npm test` 622/622；`test:docs` 21/21；`arch:lint` PASS |
| 专项报告 | `docs/validation/P2_G3_R6_REPORT.md` |
| 验收记录 | `docs/P2_G3_R6_ACCEPTANCE_RECORD.md` |
| reviewer | 项目负责人 |
| review_status | `ACCEPTED`（首轮 `REJECTED`；补强已验收） |

R6 完成不自动完成 G3 整体验收；G3 需在 R4/R5/R6 全部通过后单独申请整体验收。
