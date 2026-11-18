# P2 G3 R5 补充整改授权申请 — Grant 签发与绑定

> 日期：2026-11-18
> 状态：**R5 首轮验收未通过；本申请仅请求 R5 最小补强与一次补充 `G3_DRYRUN` 批次；R6 / G3 整体未授权；不包含提交、tag、推送。**
> 依据：
> - R5 独立验收意见（2026-11-18）：发送资格 grant 可被伪造
> - `docs/P2_MOCK_VALIDATION_G3_R5_AUTHORIZATION_APPLICATION.md`
> - `docs/validation/P2_G3_R5_REPORT.md`
> - 首轮 R5 批次原始证据（保留，不覆盖）

## 0. 当前状态

| 项 | 状态 |
|---|---|
| R4 | PASS / CLOSED |
| R5 代码与测试 | 有条件整改；首轮验收未通过 |
| R5 首轮批次 | 保留，不计入 R5 验收 |
| R5 正式验收 | 未通过 |
| R5 补强 | **未授权；本申请为唯一请求** |
| R6 | 未授权 |
| G3 整体 | 未完成 |
| Commit / Tag / Push | 未授权 |

首轮批次：

```text
run_id: p2-g3_dryrun-2026-11-18T15-34-43-988Z-890569
```

该批次保持原样，不修改、不重写、不切换为 PASS；补充批次使用新的 `run_id` 和证据目录。

## 1. 缺陷陈述

当前 `MockWorker.hasGrant()` 只检查调用者传入的普通对象字段：

```js
grant.granted === true
grant.workerId === this.id
identity.requestId === grant.requestId
identity.turnId === grant.turnId
```

它没有验证：

- grant 是否由 `MockTurnRecordStore.compareAndSet()` 实际签发；
- grant 是否仍属于有效的 `requested` 记录；
- grant 是否已被消费或撤销；
- 持有者是否就是获得资格的同一个 worker 对象，而不只是相同 `id` 字符串。

因此，调用者可以自行构造：

```js
const forgedGrant = {
  granted: true,
  workerId: 'recovery-1',
  requestId: 'req-1',
  turnId: 'turn-1',
  remaining: 1,
};
```

并可能通过 `send()` / `claim()` / `handle()` 的检查。这使“发送资格必须与 CAS 胜出结果绑定”未被充分证明。

修复目标不是抵御恶意代码，而是让 test-only Mock 模型中的发送资格成为**由 store 签发、不可由普通对象字段伪造的能力凭证**。

## 2. 最小整改范围

只修改 test-only：

1. `MockTurnRecordStore` 内部维护 grant 登记（WeakMap 或等价的私有登记）；
2. 只有 `prepared → requested` CAS 成功才签发 grant；
3. grant 与 **worker 对象本身**绑定，不只绑定 `workerId` 字符串；
4. `send()` 通过 store 校验 grant，且最多消费一次；
5. `claim()` / `handle()` 通过 store 校验有效授权；
6. 增加四类负向测试。

不修改：

- CAS 状态转换（`prepared → requested`、`requested → unknown`）；
- C-53 / C-54 断言；
- P1/P2 冻结设计；
- `preflight.mjs` / `verify-evidence.mjs`；
- 生产代码、Provider、依赖。

## 3. Grant 签发与验证机制

### 3.1 签发

`MockTurnRecordStore` 内部使用私有登记，例如：

```js
this.#grants = new WeakMap(); // grant object -> metadata
```

只有 `compareAndSet()` 成功执行 `prepared → requested` 时：

1. 创建 grant 对象（可冻结，字段仅用于诊断）；
2. 在 `#grants` 中登记 metadata：

```text
worker: <worker object reference>
recordId
requestId
turnId
version: <CAS 后的记录 version>
sendRemaining: 1
valid: true
```

3. 返回该 grant。

`prepared → unknown` 或其他转换不签发 grant。

### 3.2 验证

`send()`、`claim()`、`handle()` 不再读取 grant 的公共字段做信任判断，而是调用 store 的验证接口，例如：

```text
store.consumeSend(grant, worker, identity)
store.validateGrant(grant, worker, identity)
```

验证顺序：

1. `#grants.has(grant)`：grant 必须由本 store 签发；伪造对象直接拒绝；
2. `metadata.worker === worker`：必须是同一个 worker **对象**，相同 `id` 的另一个对象也拒绝；
3. `identity.requestId` / `identity.turnId` 与登记一致；
4. `metadata.valid === true`；
5. 当前记录仍为 `requested` 且 `version === metadata.version`；
6. `send()` 额外要求 `sendRemaining >= 1`，成功后递减为 0；
7. `claim()` / `handle()` 只验证有效授权，不消耗 send 次数。

失败返回明确原因，例如：

```text
grant_not_issued
grant_worker_mismatch
grant_identity_mismatch
grant_revoked
grant_consumed
grant_record_invalid
```

### 3.3 撤销与已消费处理

- 记录离开 `requested`（例如进入 `unknown`）后，旧 grant 的 `version` / `state` 不再匹配，验证失败；
- 已消费的 grant：`sendRemaining=0`，再次 `send()` 返回 `grant_consumed`；
- 复制 grant 给另一个 worker：`metadata.worker !== worker`，返回 `grant_worker_mismatch`；
- 使用相同 `workerId` 字符串的新 worker 对象：对象引用不同，同样拒绝；
- 未经过 CAS 的伪造对象：`#grants` 中没有登记，返回 `grant_not_issued`。

## 4. 四类负向测试

补充批次至少覆盖：

1. **伪造 grant**：普通对象未经过 CAS，`send/claim/handle` 全部拒绝，计数为 0；
2. **复制 grant 给另一个 worker**：同批次的另一个 worker 对象持有胜出者 grant，全部拒绝；
3. **相同 worker ID 的不同对象**：新建一个 `id='recovery-1'` 的 worker，使用胜出者 grant，全部拒绝；
4. **重复消费已使用的 grant**：胜出者第一次 `send` 成功；第二次 `send` 返回 `grant_consumed`，`sendCalls` 仍为 1。

可追加但不作为独立门禁：

- 记录进入 `unknown` 后，胜出者 grant 再执行 `send/claim/handle` 被拒绝（`grant_revoked` / `grant_record_invalid`）。

## 5. Case 与批次组织

### 5.1 推荐方案

- `P2-R-04A`：prepared 接管 + 四类负向 grant 测试（强化原 Case）；
- `P2-R-04B`：requested 反例（使用 store 签发的 grant 语义）；
- 补充批次：**2 cases / 2 receipts**，与首轮 Case 数一致；
- 新 `run_id`、新证据目录、新 manifest、新 receipt。

### 5.2 备选方案

- 新增 `P2-R-04C` 专门承载四类负向测试；
- 补充批次：**3 cases / 3 receipts**；
- 其余不变。

推荐 5.1，保持 Case 数与首轮一致，减少范围变化；如果批准方希望负向测试有独立 receipt，则采用 5.2。

## 6. 原批次保留方式

- 首轮批次 `p2-g3_dryrun-2026-11-18T15-34-43-988Z-890569` 及其 `cases.jsonl`、`recording-receipts.jsonl`、`batch-result.json`、`evidence-reconciliation.json` 原样保留；
- 不修改、不追加、不覆盖、不把其记录改为 PASS；
- 在 R5 报告中标记为“首轮执行，验收未通过，不计入 R5 验收”；
- 补充批次使用新 `run_id`、新目录、新 `test_files_manifest_sha256`。

## 7. 补充验证是否需要新批次

需要。原因：

- 测试代码与 harness 发生变化，必须产生新的 manifest；
- 首轮证据不能代表补强后的实现；
- 首轮授权只覆盖一次 `G3_DRYRUN`，补强批次需单独授权。

补充批次要求：

```text
run_purpose: G3_DRYRUN
formal_acceptance: false
run_id: 新的 preflight 生成
evidence_dir: WSL2 原生文件系统，新目录
result: BLOCKED
verification_status: NOT_VERIFIED
claim_scope: mock_behavior
fsync: batch_result=true, evidence_directory=true
reconciliation: VALID
exit_code: 0
```

## 8. 允许修改的文件

| 文件 | 用途 |
|---|---|
| `tests/p2-contract/harness.mjs` | grant 私有登记、签发、验证、消费与撤销 |
| `tests/p2-contract/remediation.test.mjs` | P2-R-04A/B 强化（或新增 P2-R-04C，取决于批准方案） |
| `docs/validation/P2_G3_R5_SUPPLEMENT_REPORT.md` | 新增：补强专项报告 |
| `docs/validation/P2_G3_R5_REPORT.md` | 标记首轮未通过与补强状态 |
| `docs/P2_MOCK_VALIDATION_G3_R5_AUTHORIZATION_APPLICATION.md` | 同步 R5 验收与补强状态 |
| `docs/P2_MOCK_VALIDATION_G3_R5_SUPPLEMENT_AUTHORIZATION_APPLICATION.md` | 本申请与执行记录 |

不修改：

- `preflight.mjs` / `verify-evidence.mjs`；
- `contract.test.mjs` / `case-metadata.mjs`；
- P1/P2 冻结设计、`src/`、`package.json`；
- 首轮 R5 批次与 R4/G1/G2 证据。

## 9. 禁止执行

- 不修改 P1/P2 冻结设计；
- 不修改 CAS 状态转换或 C-53 / C-54 断言；
- 不运行 R6 或 G3 整体验收；
- 不实施 R7 / R8、G4 / G5 / G6；
- 不修改生产代码、Provider / Adapter / ModelRouter；
- 不使用真实 Provider、网络、凭据；
- 不做真实进程退出、SIGKILL、SQLite 并发/锁；
- 不覆盖首轮 R5 批次；
- 不 commit、不 tag、不 push。

## 10. 停止条件

1. 首轮或补强批次的证据被意外修改；
2. 需要修改冻结设计或 CAS 状态转换；
3. 需要修改 C-53 / C-54 断言；
4. 证据持久化失败、reconciliation 非 VALID、退出码非 0；
5. 需要真实进程/DB 才能证明 grant 绑定；
6. 发现新的契约缺陷。

停止后保留失败证据，只报告失败项与选项。

## 11. 补强验收标准

1. grant 只能由 `prepared → requested` CAS 成功签发；
2. 伪造 grant 被拒绝；
3. 复制 grant 给另一个 worker 被拒绝；
4. 相同 `workerId` 的不同 worker 对象被拒绝；
5. 重复消费已使用 grant 被拒绝；
6. 记录进入 `unknown` 后旧 grant 失效；
7. 胜出者仍使用原 `request_id` / `turn_id`；
8. 失败者仍为 `sendCalls=0`、`claimCalls=0`、`handlerCalls=0`；
9. P2-R-04A / P2-R-04B 独立 PASS，独立 receipt；
10. C-53 / C-54 回归 PASS；
11. 补充批次 `VALID`、fsync 完整、退出码 0；
12. 首轮批次保留且未被改写。

## 12. 授权申请

| 项 | 内容 |
|---|---|
| 申请阶段 | G3 / R5 补强 |
| 申请范围 | grant 签发来源、worker 对象绑定、消费/撤销、四类负向测试 |
| Case 方案 | ☑ 5.1 强化 P2-R-04A/B（2 cases）　☐ 5.2 新增 P2-R-04C（3 cases） |
| 申请执行 | 一次新的 `G3_DRYRUN` 补充批次 |
| 是否包含 R6 | 否 |
| 是否包含 G3 整体验收 | 否 |
| 是否包含提交 | 否 |
| 是否包含生产代码/真实 Provider/SIGKILL/SQLite | 否 |
| 申请人 | |
| 申请日期 | |
| 批准决定 | ☑ 有条件批准（仅 R5 补强，方案 5.1） |
| 批准人 | 项目负责人 |
| 批准日期 | 2026-11-18 |
| 条件/保留意见 | 见 §12.1 |

### 12.1 正式授权记录（2026-11-18）

批准 R5 补强，方案 5.1：

| 项 | 决定 |
|---|---|
| P2-R-04A | 批准：prepared 接管 + 四类 grant 负向测试 |
| P2-R-04B | 批准：requested 后恢复反例 |
| Case / Receipt | 2 cases / 2 receipts |
| Grant 私有登记 | 批准 |
| Worker 对象身份绑定 | 批准 |
| send 一次性消费 | 批准 |
| claim / handle 授权校验 | 批准 |
| unknown 后旧 grant 失效 | 批准，作为验收项 |
| C-53 / C-54 | 仅原断言回归，不得修改 |
| 新批次 | 批准一次，必须新 `run_id`、新目录、新 manifest、独立 receipts |
| R6 / G3 整体 | 未授权 |
| Commit / Tag / Push | 未授权 |

批准条件：

1. grant 登记与 `sendRemaining` 必须由 Store 私有管理；
2. grant 必须绑定实际 worker 对象引用；
3. `send` / `claim` / `handle` 均须通过 Store 验证；
4. `unknown` 后旧 grant 必须失效；
5. 首轮批次原样保留；
6. 新批次独立生成 `run_id`、证据目录、manifest 和 receipts；
7. 不得扩大到生产代码、真实 Provider、真实 SQLite 或进程级测试。

方案 5.2 不采用。

## 13. 执行记录

> 待批准后填写。

| 项 | 值 |
|---|---|
| 执行状态 | **R5 补强 PASS / CLOSED（2026-11-19）** |
| `run_id` | `p2-g3_dryrun-2026-11-18T15-57-22-677Z-ad0d2a` |
| `run_purpose` | `G3_DRYRUN` |
| `formal_acceptance` | `false` |
| P2-R-04A | PASS；`BLOCKED / NOT_VERIFIED` |
| P2-R-04B | PASS；`BLOCKED / NOT_VERIFIED` |
| P2-R-04C（如采用 5.2） | 不适用（采用 5.1） |
| C-53 / C-54 回归 | PASS（断言未修改） |
| 记录器自测 | 17/17 PASS |
| 证据核算 | `VALID`，0 errors；2 cases / 2 receipts |
| fsync / 退出码 | `batch_result=true`、`evidence_directory=true` / 0 |
| 证据目录（原生） | `/root/p2-evidence/p2-g3-r5-dryrun-linux-20261118T155722Z/` |
| 证据目录（交付副本） | `artifacts/p2-g3-r5-dryrun-linux-20261118T155722Z/` |
| 全量回归 | `npm test` 622/622；`test:docs` 21/21；`arch:lint` PASS |
| 专项报告 | `docs/validation/P2_G3_R5_SUPPLEMENT_REPORT.md` |
| 验收记录 | `docs/P2_G3_R5_ACCEPTANCE_RECORD.md` |
| reviewer | 项目负责人 |
| review_status | `ACCEPTED` |

R5 补强完成不自动授权 R6。R6 需单独授权申请。
