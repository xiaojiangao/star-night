# P2 G3 分阶段授权申请 — R4 → R5 → R6

> 日期：2026-11-18
> 状态：**R4 PASS / CLOSED（2026-11-18）；R5 / R6 未授权；不包含提交、tag、推送或 G5。**
> 依据：
> - `docs/P2_MOCK_VALIDATION_REMEDIATION_PLAN.md` §7–§9 与 G3 门禁
> - `docs/P2_G2_ACCEPTANCE_RECORD.md`（G2 PASS / CLOSED）
> - `docs/P2_MOCK_VALIDATION_G2_AUTHORIZATION_APPLICATION.md`（G2 授权与证据协议先例）
> 范围：G3 仅处理 R4 / R5 / R6；本申请的实际执行范围仅到 R4。

## 0. 当前状态

| 项 | 状态 |
|---|---|
| G0 整改方案 | 已批准 |
| G1 | PASS / CLOSED |
| G2（R3 JCS） | PASS / CLOSED |
| R4 Probe 迟到结果 | **未授权** |
| R5 CAS 恢复接管 | 未授权 |
| R6 Mock Transaction | 未授权 |
| G3 整体 | 未授权；本申请为分阶段授权申请 |
| G5 / commit / tag / push | 未授权 |
| 真实 Provider / 网络 / 凭据 / SIGKILL / 真实 DB | 未授权 |
| P1 / P2 冻结设计 | 保持不变 |

G2 PASS 不构成 G3 或 R4/R5/R6 的执行授权。本申请不引用、不修改 G2 已验收的 JCS 实现、固定向量、批次或证据。

## 1. 申请目的与授权模型

G3 默认按 **R4 → R5 → R6 串行推进、逐项验收、逐项授权**：

```text
R4 PASS / CLOSED
  → 单独提交 R5 授权申请
  → R5 PASS / CLOSED
  → 单独提交 R6 授权申请
  → R6 PASS / CLOSED
  → G3 整体验收
```

本申请**只请求 R4 的执行授权**。R5 / R6 在本文件中仅作规划说明，不构成执行授权。

如批准方希望一次性批准三阶段但保留阶段门禁，必须在批准决定中明确写出；否则默认按逐项授权执行。

每阶段完成后的正常状态是：当前阶段 PASS，下一阶段仍为未授权，直到单独批准。

## 2. 总体顺序与门禁

| 阶段 | 验证目标 | 前置门禁 | 完成后门禁 |
|---|---|---|---|
| R4 | 过期 Probe 的迟到成功/失败必须被拒绝，正确性不依赖调用方先清理 | 本申请批准 | R4 PASS 后才可申请 R5 |
| R5 | 恢复者接管 `prepared` 并竞争 CAS；`requested` 后禁止重发或换新身份 | R4 PASS / CLOSED | R5 PASS 后才可申请 R6 |
| R6 | Mock Transaction 的 ToolCall receipt 与状态原子提交、失败回滚 | R5 PASS / CLOSED | R6 PASS 后才可申请 G3 整体验收 |

任何阶段失败时，只处理该阶段明确失败项；不得开启无边界的重复整改，也不得用后续阶段绕过。

## 3. R4 阶段（本次申请）

### 3.1 当前问题

`tests/p2-contract/harness.mjs` 的 `CircuitBreaker.completeProbe()` 目前只校验：

- `this.probe` 存在；
- `token` 匹配。

它**没有校验 `now < this.probe.expiresAt`**。因此，如果调用方没有先执行 `expireProbe()`，过期 probe 的迟到成功仍可能被接受并关闭熔断。

现有 C-52 只覆盖：

- 第二个 probe 获取失败；
- 错误 token 返回 `applied: false`；
- 显式 `expireProbe()` 后回到 open。

没有覆盖“过期但未清理的迟到结果”。

### 3.2 R4 允许范围

仅限 test-only：

1. 修改 `CircuitBreaker.completeProbe()`，由结果提交路径自身校验租约有效期：
   - 当 `now >= probe.expiresAt` 时，返回 `{ applied: false, reason: 'probe_expired' }`；
   - 不改变 `state`、不增加成功计数、不关闭熔断、不释放/改写 probe（清理仍由 `expireProbe()` 负责）；
   - 错误 token 继续返回 `{ applied: false }`；
   - 迟到失败同样被拒绝，不污染 generation。
2. 增加 `P2-R-03` 测试用例（新文件 `tests/p2-contract/remediation.test.mjs`，不修改 C-52）。
3. 在 test-only harness 中记录足够的状态用于断言：`state`、`failures`、`generation`、`probe`、`cooldownUntil`。
4. 不修改 C-52 的行为断言；C-52 必须继续 PASS。

### 3.3 P2-R-03 测试要求

严格按以下时间线，使用可控时钟：

```text
t=0      open，cooldown 结束
t=1000   acquireProbe(A) 成功，expiresAt=1100
t=1200   A 已过期；不调用 expireProbe()
t=1201   completeProbe(A, success) -> applied=false / probe_expired
         state 仍为 half-open，不进入 closed，成功计数不增加
t=1202   completeProbe(A, failure) -> applied=false / probe_expired
         generation 不被旧结果推进
t=1203   expireProbe() -> true，租约释放，进入 open + cooldown
t=1300   cooldown 结束后 acquireProbe(B) 成功，generation 已变化
t=1301   旧 A token 再次 complete -> applied=false
t=1302   B 的结果正常生效
```

必须覆盖：

- `completeProbe()` 自身检查过期，不依赖调用方先执行 `expireProbe()`；
- 过期未清理时，成功与失败结果都不得提交；
- 清理后旧 token 不可用；
- 旧 generation 结果不得改变新状态；
- 唯一 probe 资格仍成立；
- 同一逻辑请求只结算一次。

### 3.4 R4 结果语义

| 字段 | 值 |
|---|---|
| `run_purpose` | `G3_DRYRUN` |
| `formal_acceptance` | `false` |
| `result` | `BLOCKED` |
| `verification_status` | `NOT_VERIFIED` |
| `claim_scope` | `mock_behavior` |
| `mock_state_model` | `CircuitBreaker in-memory probe lease` |
| `mock_transaction_model` | `none` |

R4 的 PASS 只表示 **Mock 状态机**中过期 Probe 的迟到结果被拒绝；不表示真实并发、真实计时器、真实进程或数据库行为已验证。

### 3.5 R4 验收标准

1. P2-R-03 全部断言 PASS；
2. 现有 C-52 不回退；
3. 过期未清理的成功与失败结果均被拒绝；
4. 清理后旧 token 不可用，新 generation 不被旧结果污染；
5. 报告明确写出“Mock 状态机，不是真实并发/DB 验证”；
6. 证据批次满足 §6 的持久化与核算要求；
7. 全量回归通过：`npm test`、`test:docs`、`arch:lint`。

## 4. R5 阶段（仅规划，未授权）

> 本阶段需在 R4 PASS 后单独提交授权申请。本节不构成执行授权。

### 4.1 目标

验证恢复者接管 `prepared` 记录并竞争 CAS；`requested` 后禁止重新取得发送资格或自动重放。

### 4.2 规划范围

- 修改 test-only `TurnState` 或新增独立的 Mock 持久化记录模型，使用两个独立 worker 对象与 CAS，而不是同一内存对象先到先得；
- 增加 `P2-R-04`：
  - worker-A 在 `prepared → requested` CAS 前退出；
  - 持久化记录仍为 `prepared`；
  - R1/R2 竞争同一条记录 CAS，只有一个胜出；
  - 失败者零发送、零 Handler、零 Claim，不生成新 `request_id` / `turn_id`；
  - 胜出者使用原 `request_id` / `turn_id`；
- 补强 `requested` 反例（可并入 P2-R-04 或扩展 C-54）：
  - CAS 已成功后记录为 `requested`；
  - 恢复者不得再次取得发送资格；
  - 不得退回 `prepared`、不得自动重放；
  - 无法证明未发送时进入 `unknown`，不新建 turn；
- 报告写明 `mock_state_model` 及不包含的真实进程/SIGKILL/SQLite 并发范围。

### 4.3 规划验收标准

- `prepared` 接管路径被真实模拟；
- 唯一胜出者可发送；
- `requested` 后恢复者零发送资格；
- 不产生新身份、不退回、不自动重放；
- Mock 状态机与真实 SIGKILL/DB 并发严格区分。

## 5. R6 阶段（仅规划，未授权）

> 本阶段需在 R5 PASS 后单独提交授权申请。本节不构成执行授权。

### 5.1 目标

使用显式 Mock 事务模型验证 ToolCall receipt 与 `toolcalls_persisted` 状态的 all-or-nothing 语义。

### 5.2 规划范围

- 在 test-only harness 中增加 Mock 事务接口：

```text
begin()
insertToolCall(...)
markToolCallsPersisted(...)
commit()
rollback()
snapshot()
```

- 增加 `P2-R-05`，覆盖：
  - 全部成功：N 个 ToolCall 与状态标记同时可见；
  - 第 k 个 ToolCall 写入失败：全部回滚，状态仍为 `response_persisted`；
  - 状态标记写入失败：全部回滚；
  - 重复提交不产生第二套记录；
  - 提交后只验证 Mock 快照；
- 报告写明 `mock_transaction_model`；
- 真实 SQLite 事务、WAL、锁竞争、进程崩溃、断电恢复仍为 `NOT_VERIFIED` / `DEFERRED`，不得写成 PASS。

### 5.3 规划验收标准

- 所有成功/失败分支快照符合 all-or-nothing；
- 不存在部分 ToolCall 或部分状态；
- Mock 事务与真实 DB 事务严格区分；
- 真实 DB 事务另立 subprocess/持久化门禁，不在 R6 内宣称。

## 6. 每阶段证据协议

每阶段必须使用独立批次：

```text
run_purpose: G3_DRYRUN
formal_acceptance: false
run_id: 由 preflight 生成
evidence_dir: WSL2 原生文件系统，独立目录
```

每个批次必须满足：

1. 新的 `run_id` 与独立证据目录，不覆盖 G1/G2 或前一阶段；
2. 新的 `test_files_manifest_sha256`，覆盖本阶段实际测试文件；
3. `preflight.json` 记录 `test_commit`、`git_dirty`、`design_sha256`、manifest；
4. `cases.jsonl` + `recording-receipts.jsonl`，run_purpose=`G3_DRYRUN`；
5. `batch-result.json` 记录 `batch_result=true`、`evidence_directory=true`、`execution_status=SUCCESS`；
6. `evidence-reconciliation.json` 为 `VALID`，0 errors；
7. runner 实际退出码为 0，并保留在 `exit-code.txt`；
8. `SHA256SUMS.txt` 覆盖证据目录内文件；
9. 结果语义统一为 `BLOCKED / NOT_VERIFIED`，不得冒充 P2-C 正式 PASS；
10. 报告明确本阶段证明范围与不包含项。

## 7. R4 允许修改的文件

| 文件 | 用途 |
|---|---|
| `tests/p2-contract/harness.mjs` | `CircuitBreaker.completeProbe()` 过期检查 |
| `tests/p2-contract/remediation.test.mjs` | 新增：P2-R-03 |
| `tests/p2-contract/preflight.mjs` | 新增 `G3_DRYRUN` run_purpose 允许值 |
| `tests/p2-contract/verify-evidence.mjs` | 只读核算器支持 `G3_DRYRUN` 的 BLOCKED/NOT_VERIFIED 语义 |
| `tests/p2-contract/run-remediation.mjs` | 新增：G3 阶段证据编排（复用 G1/G2 协议） |
| `docs/validation/P2_G3_R4_REPORT.md` | 新增：R4 专项报告 |
| `docs/P2_MOCK_VALIDATION_G3_AUTHORIZATION_APPLICATION.md` | 本申请与后续执行记录 |

不得修改：

| 路径 | 原因 |
|---|---|
| `src/**` | 生产代码不在 R4 |
| `docs/P2_PROVIDER_CONTRACT_DESIGN.md` | P2 冻结设计 |
| `docs/REAL_PROVIDER_GATE_DESIGN_v1.md` | P1 冻结设计 |
| `docs/P1_*.md`、`docs/P2_PROVIDER_CONTRACT_FREEZE*.md` | 冻结基线 |
| `tests/p2-contract/contract.test.mjs` | C-52 保持原样；新用例放独立文件 |
| `tests/p2-contract/case-metadata.mjs` | P2-C 元数据不在 R4 修改 |
| G1/G2 已生成证据 | 只读，不覆盖、不嫁接 |
| `package.json` / `package-lock.json` | 不新增依赖 |

## 8. 禁止执行

- 不修改 P1/P2 冻结设计；
- 不修改 JCS 实现、固定向量、`sha256-jcs-v1` 语义；
- 不修改 G1/G2 已验收证据或报告；
- 不运行 R5 / R6（未授权）；
- 不实施 R7 / R8、G4 / G5 / G6；
- 不修改 `src/`、生产 Provider / Adapter / ModelRouter；
- 不使用真实 Ollama / DeepSeek、真实网络、真实凭据；
- 不做真实 SIGKILL、真实进程退出、真实 SQLite 事务/WAL/锁竞争；
- 不把 Mock 状态机结果宣称为真实 DB/进程验证；
- 不 commit、不 tag、不 push；
- 不在 R4 内顺带修改 C-52 断言或补 C-53/C-54/C-56。

## 9. 停止条件

出现以下任一情况，立即停止 R4 并保留失败证据：

1. 现有 C-52 因 `completeProbe()` 过期检查而回退；
2. 必须修改 P1/P2 冻结设计才能通过；
3. 必须修改 C-52 断言语义或扩大 P2-C 范围；
4. 证据持久化（文件 fsync 或目录 fsync）失败；
5. reconciliation 非 VALID 或退出码非 0；
6. 需要真实并发/真实计时器/真实 DB 才能证明目标；
7. 发现契约缺陷或设计冲突。

停止后只报告失败项和选项，不自行修改冻结设计、不手工补结果、不开启无边界的重复整改。

## 10. 风险与控制

| 风险 | 控制 |
|---|---|
| 把过期结果拒绝写成“真实并发已验证” | 报告限定 Mock 状态机；真实并发/SIGKILL/DB 仍为未验证 |
| 修改 C-52 或 P2-C 范围 | 新用例独立文件；C-52 只做回归 |
| 清理动作成为正确性前提 | `completeProbe()` 自身检查 `expiresAt`；测试不先调用 `expireProbe()` |
| 旧 generation 污染新状态 | 断言 generation 与旧 token 失效 |
| 证据路径/WSL 目录 fsync 失败 | 沿用 G2 补充批次的 WSL 原生文件系统与 `exit-code.txt` |
| 把 R4 PASS 当成 R5 授权 | 本申请只批准 R4；R5 需单独申请 |
| 顺带改 TurnState/Mock Transaction | R4 文件白名单；`git diff` 审核 |

## 11. 授权申请（R4）

| 项 | 内容 |
|---|---|
| 申请阶段 | G3 / R4 |
| 申请范围 | CircuitBreaker Probe 过期与迟到结果拒绝 |
| 申请执行 | test-only 修改 + `P2-R-03` + 一次 `G3_DRYRUN` 证据批次 |
| 总体顺序 | R4 → R5 → R6，串行、逐项授权 |
| 是否包含 R5 | 否（R4 PASS 后单独申请） |
| 是否包含 R6 | 否（R5 PASS 后单独申请） |
| 是否包含提交 | 否 |
| 是否包含生产代码 | 否 |
| 是否包含真实 Provider/网络/SIGKILL/DB | 否 |
| 是否可统计为 P2-C 正式 PASS | 否 |
| 申请人 | |
| 申请日期 | |
| 批准决定 | ☑ 有条件批准（仅 R4） |
| 批准人 | 项目负责人 |
| 批准日期 | 2026-11-18 |
| 条件/保留意见 | 见 §11.1 三条执行说明 |

### 11.1 正式授权记录（2026-11-18）

批准 R4 单项执行：

| 项 | 决定 |
|---|---|
| R4 / P2-R-03 | 批准 |
| R5 / P2-R-04 | 未授权 |
| R6 / P2-R-05 | 未授权 |
| G3 整体验收 | 未授权 |
| G4 / G5 / G6 | 未授权 |
| 生产代码、真实 Provider | 未授权 |
| 真实网络、凭据、SIGKILL、SQLite | 未授权 |
| Commit / Tag / Push | 未授权 |

批准修改范围：

- `tests/p2-contract/harness.mjs` 中 test-only `CircuitBreaker.completeProbe()`；
- 新增 `tests/p2-contract/remediation.test.mjs`，实现 P2-R-03；
- 按白名单修改 `preflight.mjs`、`verify-evidence.mjs`；
- 新增 `run-remediation.mjs`；
- 新增/更新 R4 专项报告与本文执行记录；
- 执行一次 R4 `G3_DRYRUN` 正式证据批次及授权范围内回归。

三条执行说明：

1. **cooldown 必须确定。** 测试使用显式固定值或推进可控时钟直到 `cooldownUntil` 到达；不依赖真实等待，也不依赖隐含默认时长。
2. **过期结果拒绝必须保持状态不变。** 对匹配的过期 token，`completeProbe()` 在任何成功/失败状态更新之前检查有效期；必须先断言 `state`、`failures`、`generation`、`probe`、`cooldownUntil` 不变，随后显式调用 `expireProbe()` 才允许清理状态转换。
3. **“同一逻辑请求只结算一次”限定为 Mock 层语义。** 即：同一 Probe token 的过期结果不得提交状态变化，重复或迟到结果不得污染后续 generation；该测试不证明 Provider 请求、ToolCall 或持久化记录的端到端幂等。

本批准不代表 R4 已通过；需完成代码审查、测试、证据与报告并通过最终验收后，才能标记 R4 PASS / CLOSED。

未获得书面批准前：

- 不修改 `tests/p2-contract/`；
- 不新增 `remediation.test.mjs` / `run-remediation.mjs`；
- 不运行 `G3_DRYRUN`；
- 不提交、不打 tag、不推送。

## 12. 执行记录

| 项 | 值 |
|---|---|
| 执行状态 | **R4 PASS / CLOSED（2026-11-18）** |
| `run_id` | `p2-g3_dryrun-2026-11-18T15-08-08-496Z-cf4bee` |
| `run_purpose` | `G3_DRYRUN` |
| `formal_acceptance` | `false` |
| P2-R-03 | 1/1 PASS；`BLOCKED / NOT_VERIFIED` |
| C-52 回归 | PASS（断言未修改） |
| 记录器自测 | 17/17 PASS |
| 证据核算 | `VALID`，0 errors |
| fsync / 退出码 | `batch_result=true`、`evidence_directory=true` / 0 |
| 证据目录（原生） | `/root/p2-evidence/p2-g3-r4-dryrun-linux-20261118T150807Z/` |
| 证据目录（交付副本） | `artifacts/p2-g3-r4-dryrun-linux-20261118T150807Z/` |
| 全量回归 | `npm test` 622/622；`test:docs` 21/21；`arch:lint` PASS |
| 专项报告 | `docs/validation/P2_G3_R4_REPORT.md` |
| 验收记录 | `docs/P2_G3_R4_ACCEPTANCE_RECORD.md` |
| reviewer | 项目负责人 |
| review_status | `ACCEPTED` |

R4 完成不自动授权 R5。R5 需单独授权申请。
