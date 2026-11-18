# P2 G3 R5 独立授权申请 — CAS 恢复接管

> 日期：2026-11-18
> 状态：**R5 补强 PASS / CLOSED（2026-11-19）；R6 / G3 整体未授权；不包含提交、tag、推送或 G5。**
> 依据：
> - `docs/P2_MOCK_VALIDATION_REMEDIATION_PLAN.md` §8（R5）
> - `docs/P2_G3_R4_ACCEPTANCE_RECORD.md`（R4 PASS / CLOSED）
> - `docs/P2_MOCK_VALIDATION_G3_AUTHORIZATION_APPLICATION.md`（G3 分阶段授权先例）
> 前置门禁：R4 PASS / CLOSED（已满足）

## 0. 当前状态

| 项 | 状态 |
|---|---|
| R4 Probe 过期与迟到结果 | PASS / CLOSED |
| R5 CAS 恢复接管 | **未授权；本申请为本阶段唯一请求** |
| R6 Mock Transaction | 未授权 |
| G3 整体 | 未完成 |
| G5 / commit / tag / push | 未授权 |
| 真实 Provider / 网络 / 凭据 / SIGKILL / SQLite | 未授权 |
| P1 / P2 冻结设计 | 保持不变 |

R4 PASS 不构成 R5 执行授权；本申请不修改 R4 已验收的 CircuitBreaker、证据或报告。

## 1. 申请目的

申请获得 **R5 单项执行授权**：

> 在 test-only Mock 模型中使用两个独立工作者与持久化状态记录，验证 `prepared` 记录的恢复接管与 CAS 竞争，以及 `requested` 后禁止恢复者重新取得发送资格或自动重放。

R5 只证明 Mock 状态机与参考持久化记录模型；不证明真实进程退出、真实 SIGKILL、真实 SQLite 并发/锁或真实恢复调度。

## 2. 当前问题

`tests/p2-contract/harness.mjs` 的 `TurnState` 目前是单个内存对象：

```js
acquireSend(worker) {
  if (this.state !== 'prepared') return { won: false };
  this.state = 'requested';
  this.generation += 1;
  return { won: true, worker, generation: this.generation };
}
```

现有 C-53 只证明“同一内存对象上第二个调用失败”；C-54 只证明“requested 后同一对象不能再次 acquire，`recover()` 返回 unknown”。

没有证明：

- 原工作者在 `prepared` 状态退出，持久化记录仍为 `prepared`；
- 两个独立恢复者竞争同一条持久化记录的 CAS；
- 只有一个恢复者胜出，失败者零发送、零 Claim、零 Handler；
- 胜出者使用原 `request_id` / `turn_id`，不生成新身份；
- `requested` 后恢复者不得重新取得发送资格、不得退回 `prepared`、不得自动重放；
- 无法证明未发送时进入 `unknown`，而不是重发。

## 3. R5 允许范围

仅限 test-only：

1. 在 `tests/p2-contract/harness.mjs` 中新增 Mock 持久化记录模型（或等价类），至少包含：

```text
record_id
state: prepared / requested / unknown
request_id
turn_id
generation
version
last_worker
```

2. 新增 CAS 接口：

```text
compareAndSet(recordId, expectedVersion, expectedState, nextState, worker)
```

只有一个调用者能以正确的 `expectedVersion` / `expectedState` 推进记录；失败者返回 `{ won: false }`，不改变记录。

3. 新增两个独立 worker 对象（测试内构造），至少记录：

```text
sendCalls
claimCalls
handlerCalls
usedRequestId
usedTurnId
```

4. 新增 `P2-R-04A` 与 `P2-R-04B`，分别覆盖 prepared 接管与 requested 反例；同一批次、两个独立 case / receipt。
5. C-53 / C-54 保持原样，只做回归，不修改断言。

## 4. P2-R-04A / P2-R-04B 测试要求

### 4.1 P2-R-04A：prepared 接管路径

```text
1. 创建 prepared 记录并持久化，记录 request_id / turn_id / version。
2. worker-A 读取记录，但在 prepared → requested CAS 之前退出。
   “退出”在 Mock 中表示为不执行 CAS，不模拟真实进程。
3. 确认记录仍为 prepared，version 未变，worker-A 没有发送资格。
4. 恢复者 R1、R2 分别读取同一条记录（相同 version）。
5. R1、R2 竞争 compareAndSet(prepared → requested)。
6. 恰好一个胜出；记录变为 requested，version 递增一次。
7. 失败者：
   - sendCalls = 0
   - claimCalls = 0
   - handlerCalls = 0
   - 不得生成新 request_id / turn_id
8. 胜出者：
   - 使用原 request_id / turn_id；
   - 获得一次性发送资格；
   - 记录 CAS 结果、worker 身份、generation、持久化状态。
```

必须断言：

- 竞争前记录为 `prepared`；
- 只有一个 CAS 胜出；
- 记录只推进一次，不出现两个 `requested` 写入；
- 失败者没有任何发送/Claim/Handler 副作用；
- 胜出者身份与原记录一致。

### 4.2 P2-R-04B：requested 反例

```text
1. worker-A 成功执行 prepared → requested CAS 后退出。
2. 持久化记录为 requested。
3. 恢复者 R1、R2 读取记录，尝试取得发送资格。
4. 两者均不得再次获得发送资格。
5. 记录不得退回 prepared，不得自动重放。
6. 若无法证明请求未发送，恢复模型返回 unknown。
7. 不得新建 turn、不得生成新 request_id / turn_id。
```

必须断言：

- requested 状态下 CAS 恢复接管必然失败；
- 记录保持 requested 或按规则进入 unknown；
- 恢复者零发送、零 Claim、零 Handler；
- 不生成新身份；
- 不重置 version 或退回 prepared。

## 5. 结果语义

| 字段 | 值 |
|---|---|
| `run_purpose` | `G3_DRYRUN` |
| `formal_acceptance` | `false` |
| `result` | `BLOCKED` |
| `verification_status` | `NOT_VERIFIED` |
| `claim_scope` | `mock_behavior` |
| `mock_state_model` | `two independent workers + persisted prepared/requested record + CAS reference model` |
| `mock_transaction_model` | `none` |

P2-R-04A / P2-R-04B 不计入原 56 项 P2-C 统计，不改变 C-53 / C-54 的状态。

## 6. 计划验收标准

1. prepared 接管路径被真实模拟；
2. 唯一 CAS 胜出者取得一次性发送资格；
3. `requested` 后恢复者不得重新取得发送资格；
4. 失败者零发送、零 Claim、零 Handler；
5. 胜出者使用原 `request_id` / `turn_id`，不产生新身份；
6. 不把 `requested` 退回 `prepared`，不自动重放；
7. 无法证明未发送时进入 `unknown`；
8. C-53 / C-54 回归 PASS；
9. 证据批次 `G3_DRYRUN` 满足持久化、fsync、reconciliation 与退出码要求；
10. 报告写明 `mock_state_model` 及不包含的真实进程/SIGKILL/SQLite 并发范围。

补充验收清单：

- [ ] P2-R-04A 独立 PASS，独立 receipt；
- [ ] P2-R-04B 独立 PASS，独立 receipt；
- [ ] 两个 Case 使用同一批次，但各有独立结果记录；
- [ ] prepared 路径只有一个 CAS 胜出者；
- [ ] 失败者没有发送、Claim、Handler 副作用；
- [ ] 胜出者使用原始 `request_id` / `turn_id`；
- [ ] requested 路径不能重新取得发送资格；
- [ ] unknown 不触发重试或身份重建；
- [ ] C-53 / C-54 原断言不变且回归通过；
- [ ] 批次证据、fsync、reconciliation、退出码均符合要求。

## 7. 允许修改的文件

| 文件 | 用途 |
|---|---|
| `tests/p2-contract/harness.mjs` | 新增/扩展 test-only 持久化记录模型、CAS 与 worker 计数模型 |
| `tests/p2-contract/remediation.test.mjs` | 新增 P2-R-04A / P2-R-04B |
| `tests/p2-contract/run-remediation.mjs` | 仅在必要时调整测试目标；不改变证据协议 |
| `docs/validation/P2_G3_R5_REPORT.md` | 新增：R5 专项报告 |
| `docs/P2_MOCK_VALIDATION_G3_R5_AUTHORIZATION_APPLICATION.md` | 本申请与执行记录 |

不需要修改：

- `preflight.mjs` / `verify-evidence.mjs`（`G3_DRYRUN` 已支持）；
- `contract.test.mjs` / `case-metadata.mjs`（C-53 / C-54 只回归）；
- P1/P2 冻结设计、`src/`、`package.json`；
- R4 已验收证据与 G1/G2 证据。

## 8. 禁止执行

- 不修改 P1/P2 冻结设计；
- 不修改 JCS 实现、固定向量或 R4 已验收代码语义；
- 不运行 R6 或 G3 整体验收；
- 不实施 R7 / R8、G4 / G5 / G6；
- 不修改生产代码、Provider / Adapter / ModelRouter；
- 不使用真实 Ollama / DeepSeek、真实网络、真实凭据；
- 不做真实进程退出、真实 SIGKILL、真实 SQLite 事务/WAL/锁竞争；
- 不把 Mock 状态机或参考记录模型宣称为真实持久化/并发验证；
- 不 commit、不 tag、不 push；
- 不在 R5 内修改 C-53 / C-54 断言或补 R6 内容。

## 9. 停止条件

出现以下任一情况，立即停止 R5 并保留失败证据：

1. C-53 / C-54 回归失败；
2. 必须修改 P1/P2 冻结设计才能通过；
3. 必须修改 C-53 / C-54 断言语义；
4. 需要真实进程退出、真实 SIGKILL 或真实 SQLite 并发才能证明目标；
5. 证据持久化（文件 fsync 或目录 fsync）失败；
6. reconciliation 非 VALID 或退出码非 0；
7. 发现契约缺陷或设计冲突。

停止后只报告失败项与选项，不自行修改冻结设计、不手工补结果、不开启无边界的重复整改。

## 10. 风险与控制

| 风险 | 控制 |
|---|---|
| 把 Mock CAS 写成真实 DB 并发 | 报告限定参考记录模型；真实 SQLite/进程仍为未验证 |
| 胜出者换新身份 | 断言使用原 `request_id` / `turn_id` |
| 失败者仍发送/Claim/Handler | worker 计数断言为 0 |
| requested 后被退回 prepared | CAS 只允许 prepared→requested；断言状态不倒退 |
| 无法证明未发送却重放 | 恢复模型返回 unknown；不新建 turn、不重发 |
| 沿用 C-53 的单对象先到先得 | 使用两个独立 worker + 持久化记录 + version CAS |
| 证据批次被复用 | 新 `run_id`、新目录、新 manifest |

## 11. 授权申请（R5）

| 项 | 内容 |
|---|---|
| 申请阶段 | G3 / R5 |
| 申请范围 | prepared 恢复接管 CAS；requested 禁止重发 |
| 申请执行 | test-only 修改 + P2-R-04A / P2-R-04B + 一次 `G3_DRYRUN` 证据批次 |
| 前置门禁 | R4 PASS / CLOSED（已满足） |
| 是否包含 R6 | 否（R5 PASS 后单独申请） |
| 是否包含 G3 整体验收 | 否 |
| 是否包含提交 | 否 |
| 是否包含生产代码 | 否 |
| 是否包含真实 Provider/网络/SIGKILL/SQLite | 否 |
| 是否可统计为 P2-C 正式 PASS | 否 |
| 申请人 | |
| 申请日期 | |
| 批准决定 | ☑ 有条件批准（仅 R5，拆分为 P2-R-04A / P2-R-04B） |
| 批准人 | 项目负责人 |
| 批准日期 | 2026-11-18 |
| 条件/保留意见 | 见 §11.1 四项执行约束 |

### 11.1 正式授权记录（2026-11-18）

R5 单项有条件批准；R6 / G3 整体不批准。

**Case 拆分：**

| Case ID | 验证内容 | 核心验收目标 |
|---|---|---|
| P2-R-04A | prepared 恢复接管 | 两个恢复者竞争同一记录，唯一 CAS 胜出者获得一次性发送资格 |
| P2-R-04B | requested 恢复反例 | 恢复者不能再次获得发送资格；无法证明未发送时进入 unknown，不重放 |

两项属于同一 R5 批次，使用同一 `run_id` 与证据目录，但各有独立 case / receipt / 结果记录。

**四项执行约束：**

1. **CAS 版本语义**
   - 两个恢复者先读取同一条记录，持有相同的 `expectedVersion` 与 `expectedState`；
   - 只有正确版本/状态的 CAS 能推进记录；
   - 失败者不得通过重新读取、自动重试或生成新身份绕过本次竞争结果；
   - CAS 成功一次只推进一个版本。

2. **发送资格与 CAS 胜出结果绑定**
   - 只有 CAS 胜出者获得一次性发送资格；
   - 资格不能由 worker 本地状态产生，也不能被其他 worker 复制；
   - 发送资格最多消费一次；
   - 失败竞争者 `sendCalls=0`、`claimCalls=0`、`handlerCalls=0`；
   - 若只验证资格授予而未调用实际 Mock send，报告不得写成已证明实际发送。

3. **requested 后单向安全处理**
   - `requested` 不得回退 `prepared`；
   - 恢复者不得再次获得发送资格；
   - 无法证明未发送时进入 `unknown`；
   - `unknown` 是安全停止状态，不触发重试、不生成新 `request_id` / `turn_id`、不自动重放。

4. **两个独立 worker 不等于真实并发**
   - 通过确定性交错模拟两个 worker 对同一记录竞争 CAS；
   - 报告必须写明：两个独立 worker 对象、同一 Mock 持久化记录、相同版本读取、确定性顺序、唯一胜出；
   - 不得宣称验证了真实线程竞争、真实进程并发、SQLite 原子性或跨进程锁。

未获得书面批准前：

- 不修改 `tests/p2-contract/` 中的 R5 相关实现；
- 不新增 P2-R-04A / P2-R-04B；
- 不运行 R5 `G3_DRYRUN`；
- 不提交、不打 tag、不推送。

## 12. 执行记录

> 待 R5 授权批准后填写。

| 项 | 值 |
|---|---|
| 执行状态 | **R5 补强 PASS / CLOSED（2026-11-19）** |
| 补强申请 | `docs/P2_MOCK_VALIDATION_G3_R5_SUPPLEMENT_AUTHORIZATION_APPLICATION.md` |
| 补强批次 `run_id` | `p2-g3_dryrun-2026-11-18T15-57-22-677Z-ad0d2a` |
| 补强报告 | `docs/validation/P2_G3_R5_SUPPLEMENT_REPORT.md` |
| `run_id` | `p2-g3_dryrun-2026-11-18T15-34-43-988Z-890569` |
| `run_purpose` | `G3_DRYRUN` |
| `formal_acceptance` | `false` |
| P2-R-04A | PASS；`BLOCKED / NOT_VERIFIED` |
| P2-R-04B | PASS；`BLOCKED / NOT_VERIFIED` |
| C-53 / C-54 回归 | PASS（断言未修改） |
| 记录器自测 | 17/17 PASS |
| 证据核算 | `VALID`，0 errors；2 cases / 2 receipts |
| fsync / 退出码 | `batch_result=true`、`evidence_directory=true` / 0 |
| 证据目录（原生） | `/root/p2-evidence/p2-g3-r5-dryrun-linux-20261118T153443Z/` |
| 证据目录（交付副本） | `artifacts/p2-g3-r5-dryrun-linux-20261118T153443Z/` |
| 全量回归 | `npm test` 622/622；`test:docs` 21/21；`arch:lint` PASS |
| 专项报告 | `docs/validation/P2_G3_R5_REPORT.md` |
| 验收记录 | `docs/P2_G3_R5_ACCEPTANCE_RECORD.md` |
| reviewer | 项目负责人 |
| review_status | `ACCEPTED`（首轮 `REJECTED`；补强已验收） |

R5 完成不自动授权 R6。R6 需单独授权申请。
