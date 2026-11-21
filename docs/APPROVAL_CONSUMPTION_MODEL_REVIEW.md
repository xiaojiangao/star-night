# 审批消费数据模型审查（工作稿）

> 日期：2026-11-21
> 状态：**方案 A 已实现（未提交）；未推送**
> 实现范围：仅 ToolGateway 审批消费模型；未扩展 INT-F04；Save/Rollback 未改
> 依据：第五次真实候选 E2E 失败；独立复核；现有源码
> 目标：把“授权被消费”和“文件实际执行成功”拆成两个生命周期，再决定最小改动

## 1. 当前结论

- 真实模型候选尝试停止；不再授权第六次真实请求。
- 候选生成/静态检查/沙箱回归可工作；失败候选会被正确阻断。
- 当前根因是 `tool_calls` 同时承载“审批请求”和“执行记录”，只有 `status` 区分；
  审批消费被错误地表示为执行状态（approved/executing/succeeded）。
- 第 1–8 节保留审查与设计提议；第 9 节是方案 A 的最终实施记录。
  两处如有差异，以第 9 节和实际代码为准。

## 2. 现有 `tool_calls` 表结构

`src/core/db.js:115-140`：

```sql
CREATE TABLE IF NOT EXISTS tool_calls (
  id               TEXT PRIMARY KEY,
  project_id       TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  run_id           TEXT,
  trace_id         TEXT,
  tool             TEXT NOT NULL,
  args_hash        TEXT,
  args_redacted    TEXT,
  status           TEXT NOT NULL,
  policy           TEXT NOT NULL,
  decision         TEXT,
  risk             TEXT,
  reversibility    TEXT,
  approval_hash    TEXT,
  approval_identity TEXT,
  approval_device_id TEXT,
  approved_at      INTEGER,
  expires_at       INTEGER,
  result_hash      TEXT,
  reconcile_hash   TEXT,
  error            TEXT,
  duration_ms      INTEGER,
  taint            TEXT,
  created_at       INTEGER NOT NULL,
  finished_at      INTEGER
);
```

没有 `row_kind`，没有 `consumed_at`，`status` 没有 CHECK。
审批行和执行行都是 `tool_calls`，`tool` 都是目标工具名。

## 3. 审批创建/批准/消费代码

### 3.1 createApproval

`src/core/tool-gateway.js:568-599`：

```js
createApproval(tool, args = {}, { runId, traceId, identity, deviceId } = {}) {
  // ... policy=ask 校验、路径校验
  const token = randomBytes(24).toString('hex');
  const id = randomUUID();
  this._insertCall({
    id, tool, args, policy: 'ask', decision: null,
    status: 'awaiting_approval',
    risk: spec.risk, reversibility: spec.reversibility,
    runId, traceId,
    approvalHash: sha256(token),
    approvalIdentity: identity ?? this.identity,
    approvalDeviceId: deviceId ?? this.deviceId,
  });
  return { id, token, expiresAt: Date.now() + this.approvalTtlMs };
}
```

### 3.2 approve

`src/core/tool-gateway.js:601-619`：

```js
approve(approvalId, token, { identity = null, deviceId = null } = {}) {
  const row = ...;
  assertTransition('tool_call', row.status, 'approved');
  if (row.approval_hash !== sha256(token)) throw APPROVAL_TOKEN;
  this._assertBinding(row, { identity, deviceId });
  this.db.prepare(`
    UPDATE tool_calls
    SET status = 'approved', decision = 'approved', approved_at = ?, expires_at = ?
    WHERE id = ?
  `).run(now, now + this.approvalTtlMs, approvalId);
}
```

### 3.3 _consumeApproval（问题核心）

`src/core/tool-gateway.js:807-825`：

```js
_consumeApproval(approvalId, tool, args, { identity = null, deviceId = null } = {}) {
  const row = ...;
  if (row.tool !== tool) throw APPROVAL_TOOL;
  if (row.args_hash !== sha256(JSON.stringify(args))) throw APPROVAL_ARGS;
  this._assertBinding(row, { identity, deviceId });
  if (row.status !== 'approved' || row.decision !== 'approved') {
    throw APPROVAL_STATE;
  }
  if (row.expires_at && row.expires_at < Date.now()) {
    throw APPROVAL_EXPIRED;
  }
  // BUG: 消费后仍是 approved，可再次消费
  this.db.prepare('UPDATE tool_calls SET status = ? WHERE id = ?')
    .run('approved', approvalId);
  return row;
}
```

### 3.4 执行阶段

`src/core/tool-gateway.js:386-424`：

```js
if (policy === 'ask') {
  if (approvalId) {
    this._consumeApproval(approvalId, tool, args, { identity, deviceId });
  } else {
    const approval = this.createApproval(tool, args, { runId, traceId });
    throw new ApprovalRequiredError(...);
  }
}
// ...
const callId = randomUUID();
this._insertCall({
  id: callId, tool, args, policy,
  decision: policy === 'ask' ? 'approved' : 'auto',
  status: 'executing',
  // ...
});
```

**关键事实**：审批消费和执行记录创建是两条独立 SQL；中间没有事务。
消费成功但执行行插入失败时，审批已被改写但没有执行记录。

### 3.5 执行记录创建/状态更新

`_insertCall`（`src/core/tool-gateway.js:910-951`）：

```js
INSERT INTO tool_calls
  (id, project_id, run_id, trace_id, tool, args_hash, args_redacted, status,
   policy, decision, risk, reversibility, approval_hash,
   approval_identity, approval_device_id, reconcile_hash, created_at)
VALUES (...)
```

`_finish`（`src/core/tool-gateway.js:953-963`）：

```js
_finish(callId, { status, resultHash, error, durationMs, taint }) {
  assertTransition('tool_call', 'executing', status);
  UPDATE tool_calls
  SET status = ?, result_hash = ?, error = ?, duration_ms = ?, taint = ?, finished_at = ?
  WHERE id = ? AND status = 'executing';
}
```

## 4. 现有状态机与查询依赖

### 4.1 state-machine.js

```js
tool_call: {
  awaiting_approval: ['approved', 'denied'],
  approved: ['executing'],
  executing: ['succeeded', 'failed', 'unknown'],
  unknown: ['succeeded', 'failed'],
}
```

### 4.2 状态读取方

| 位置 | 查询/语义 | 影响 |
|---|---|---|
| `pendingApprovals` (`tool-gateway.js:559`) | `status IN ('awaiting_approval','approved')` | 消费后必须从待审批列表消失 |
| `revokeApprovals` (`:621`) | `status IN ('awaiting_approval','approved')` | 不能撤销已消费审批 |
| `deny` (`:630`) | 仅 `awaiting_approval` | 保持 |
| `ownership.prepareHandoff` (`ownership-service.js:199`) | `status='executing'` 计数 | 审批行不能进入 executing |
| `executionState` (`tool-gateway.js:25`) | 状态→执行语义 | 需要区分审批终态与执行终态 |
| `listCalls` (`:240`) | 返回全部行 | UI/审计必须能区分审批行和执行行 |
| `reconcile/markUnknown` (`:650+`) | 只处理 executing/unknown 执行行 | 审批行不能进入这些状态 |
| `revokeApprovals` kill switch | approved/awaiting | 已消费审批不应被改回 denied |
| `result-verifier` / document handler | 查询 apply/save tool_call status | 需要保持执行状态语义 |

### 4.3 真实失败证据

- 候选 A：`executing` → handoff `TOOL_IN_FLIGHT`。
- 候选 B：`succeeded` 写在审批行 → SBOX 计数 2 次成功写入。
- 候选 C：`consumed_at` 不存在 → 运行时 SQL 失败。
- 基线：`approved` 写回自身 → 重复消费。

## 5. 两个生命周期（建议）

### A. 审批请求生命周期（授权）

```text
awaiting_approval
   ├── approved ──→ consumed
   ├── denied
   └── expired / revoked
```

- `consumed` 是授权终态，**不是执行成功**。
- 消费后不能回到 approved；重试必须新建审批。
- 执行失败不改变审批的 consumed 状态。

### B. 实际执行生命周期（副作用）

```text
(no execution row)
   └── executing ──→ succeeded
                 ├── failed
                 ├── unknown ──→ succeeded / failed
                 └── (ToolRuntime cancellation currently records failed;
                     a distinct cancelled ledger state is not implemented)
```

- 执行记录独立于审批记录。
- handoff 只看 executing 的执行行，不看审批行。
- 审批行不进入 executing/succeeded/failed。

### C. Save / Rollback（现有 EditService 链）

- 审批：`execution_approvals`，kind=apply/save，`used_at` 一次性消费。
- 执行：`edit_transactions`，状态 preparing/applied/verified/saving/saved/failed/recovery_required/save_failed。
- Rollback：当前是宿主的恢复动作，记录在 transaction error / proposal / candidate / audit；
  C3.1 冻结状态机不允许 transaction `rolled_back`。
- 设计时需要决定 rollback 是独立事件表，还是新增终态；不能复用 Save Approval。

## 6. 四个问题

### Q1：审批记录代表授权还是执行任务？

当前它被当作“执行任务”写在 `tool_calls` 里（同 tool、同 status 空间），导致混淆。
应明确：**审批记录只代表授权**；执行记录单独一行，拥有自己的生命周期。
是否需要拆 `tool_approvals` 表或增加 `row_kind` 列，是下一步的 Schema 决策。

### Q2：如何原子保证同一授权只用一次？

在审批行上做条件 UPDATE：

```sql
UPDATE tool_calls
SET status = 'consumed'
WHERE id = ? AND project_id = ?
  AND status = 'approved' AND decision = 'approved'
  AND tool = ? AND args_hash = ?
  AND approval_identity IS ? AND approval_device_id IS ?
  AND (expires_at IS NULL OR expires_at >= ?)
```

不写 `finished_at`：该字段在现有语义中表示执行完成时间，审批消费不能被记成执行完成。
`changes === 1` 才算消费成功；`changes === 0` 重新读取并区分：
已消费、未批准、参数不匹配、过期、身份/设备不匹配。
消费与执行行插入应放在同一个 DB 事务中，避免“审批已消费但没有执行记录”。

### Q3：审批消费成功但执行失败？

- 审批行：`consumed`，不回退。
- 执行行：`executing` → `failed`（或 `unknown` 后对账）。
- 审计：`tool.approval.consumed` + `tool.result` 两条。
- 重试必须创建新的审批；不能把 consumed 改回 approved。
- 如果执行行插入失败：整个事务回滚，审批不应被消费；或明确记录“已消费、无执行记录”的异常。

### Q4：Save 成功/失败、Rollback 成功/失败如何记录？

现有模型已分离：

```text
Apply Approval (execution_approvals kind=apply, used_at)
Save Approval  (execution_approvals kind=save, used_at)
Execution      (edit_transactions status)
```

需要补：

- Save 成功：transaction `saved` + receipt + version；approval used_at。
- Save 失败：transaction `save_failed`/`recovery_required`；approval 已消费，不自动恢复。
- Rollback 成功：独立记录（事件/审计/终态）；不能复用 Save Approval。
- Rollback 失败：保留 `recovery_required`/失败证据；不能伪造成功。
- 重新 Save 需要新 Save Approval，不能复用旧 token。

## 7. 最小改动候选

### 方案 A（推荐，无 Schema 列新增）

使用 `status='consumed'` 作为审批终态：

- `tool_calls.status` 是 TEXT，无 CHECK；**不需要新增列或迁移**。
- 更新 `state-machine.js`：`approved → consumed`。
- `_consumeApproval` 改为条件 UPDATE + changes 检查。
- `pendingApprovals` 仍查 awaiting/approved；consumed 自动排除。
- `revokeApprovals` 只查 awaiting/approved；consumed 不受影响。
- `executionState('consumed')` 明确返回审批终态（如 `approval_consumed`），不映射为执行成功。
- `ownership` 仍只看 executing；审批行不再进入 executing。
- 消费 + 执行行插入放在同一事务。
- 测试：重复、并发、执行失败、执行行插入失败、不同审批互斥、计数不混淆。

示意 Diff：

```diff
 tool_call: {
   awaiting_approval: ['approved', 'denied'],
-  approved: ['executing'],
+  approved: ['consumed', 'denied'],
+  consumed: [],
   executing: ['succeeded', 'failed', 'unknown'],
   unknown: ['succeeded', 'failed'],
 }
```

```diff
- this.db.prepare('UPDATE tool_calls SET status = ? WHERE id = ?').run('approved', approvalId);
+ const consumed = this.db.prepare(`
+   UPDATE tool_calls
+   SET status = 'consumed'
+   WHERE id = ? AND project_id = ? AND status = 'approved' AND decision = 'approved'
+     AND tool = ? AND args_hash = ?
+     AND approval_identity IS ? AND approval_device_id IS ?
+     AND (expires_at IS NULL OR expires_at >= ?)
+ `).run(
+   approvalId, this.projectId, tool, this._argsHash(args),
+   expectedIdentity, expectedDevice, Date.now(),
+ );
+ if (Number(consumed.changes) !== 1) {
+   // re-read, classify: used / state / args / identity / device / expired
+   throw new ToolError('APPROVAL_STATE', '审批请求已被消费或不可用。');
+ }
```

### 方案 B：新增 `consumed_at` 列

- 保留 status approved，`consumed_at` 非空表示已消费。
- 需要迁移、所有查询加 `consumed_at IS NULL`，revoke/pending/计数都要改。
- 语义比方案 A 更明确，但改动面更大。
- 当前实现（方案 A）**不复用** `finished_at`，避免把审批消费记成执行完成；
  若未来需要记录消费时间，需新增 `consumed_at` 列或独立事件。

### 方案 C：拆 `tool_approvals` 表

- 彻底分离授权与执行，最清晰；迁移和查询改动最大。
- 建议留到审批模型稳定后再评估。

## 8. Provider 模型身份

第五次请求指定 `deepseek-chat`，响应 usage 报告 `deepseek-flash`。
证据已分别保存：

```text
generation.model = deepseek-chat          （请求）
generation.usage.model = deepseek-flash   （响应）
```

后续 Provider 路由设计需检查模型身份是否一致，以及是否存在服务端别名/隐式路由；
本阶段不改 Provider。

## 9. 实施记录（2026-11-21，未提交）

### 9.1 已实现

- `state-machine.js`：审批生命周期 `approved → consumed/expired/revoked`；
  `consumed/denied/expired/revoked` 为终态；执行生命周期保持独立。
- `tool-gateway.js`：
  - `_argsHash(args)` 统一 `sha256(JSON.stringify(args || {}))`，创建、消费、执行行共用。
  - `_assertBinding` 将省略的 identity/device 解析为网关宿主绑定，并做**精确比较**；
    `approval_identity IS ?` / `approval_device_id IS ?`，NULL 是明确的“无设备”值，
    不再是任意绑定的通配符。
  - 新审批始终保存解析后的 identity（至少 `local-user`）；device 保存宿主 device
    值，宿主没有 device 时保存 null 并精确匹配。生产 gateway 已注入宿主
    identity/device（`project-execution-services.js`、`tool-runtime.js`、
    `document-tool-runtime.js`）。
  - 历史 NULL 策略：当前项目库没有审批记录（approvals=0）；若出现历史 NULL
    identity，非 NULL 宿主无法消费，需要重新审批；历史 NULL device 只能被同样
    无 device 的宿主消费，否则重新审批。不会永久保留隐式通配。
  - `_consumeApproval` 条件 UPDATE `approved → consumed`，覆盖 project/tool/args/
    identity/device/decision/status/expiry/approval_hash；不写 `finished_at`。
  - 消费与执行行插入在同一个 `runInTransaction`（`tool-gateway.js:423-447`）；
    `_run` 工具副作用在事务提交后才执行（`:472-475`）。
  - 执行行插入失败则审批消费回滚（SBOX-11）。
  - 执行失败时审批保持 `consumed`，执行行 `failed`（SBOX-10）。
  - 过期消费标记 `expired`；撤销标记 `revoked`；`deny` 保持 `denied`。
  - `executionState('consumed') = 'approval_consumed'`，不映射为执行成功。
  - 可选 `approvalToken` 在消费时校验；审批阶段仍验证 token hash。
- 查询审查：
  - `pendingApprovals` / execution-view / handoff pending approvals：仅 awaiting/approved。
  - handoff side effects：仅执行 `succeeded`，consumed 不计入。
  - ownership/recovery：仅 `executing`/`unknown` 执行行。
  - listCalls/agent replay 会显示 consumed 审批行，但不会当作执行成功。

### 9.2 测试

```text
tests/sandbox/sbox-tool-gateway.test.mjs   11/11 PASS
tests/m0c-security.test.mjs + SBOX           19/19 PASS
  SBOX-01/04/05 consumed + 并发/重复
  SBOX-06 expired；SBOX-07 revoked
  SBOX-09 消费身份/设备绑定
  SBOX-10 执行失败审批保持 consumed
  SBOX-11 执行行插入失败审批回滚
tests/m0c-security.test.mjs                8/8 PASS
tests/m3-security-verify.test.mjs          PASS
tests/contracts / tool-runtime / handoff   58/58 PASS
npm test                                   684/684 PASS
npm run test:docs                          21/21 PASS
npm run arch:lint                          PASS
```

### 9.3 未做

- 未扩展 INT-F04。
- 未新增独立的 `tool.approval.consumed` 审计事件；审批消费只体现为审批行
  `status='consumed'`，执行仍由单独的 `tool.call` / `tool.result` 记录。
- 未新增 rollback approval kind；Save/Rollback 继续使用现有
  `execution_approvals` + `edit_transactions`，rollback 仍是宿主恢复动作。
  独立 Rollback 授权/事件需要下一轮设计确认。
- 未提交、未推送、未打 tag；`281ec0a` 仍未推送。

## 10. 建议下一步

1. 评审本文件，确认两个生命周期与方案 A/B/C；
2. 决定是否允许 `status='consumed'`（无迁移）或需要 `consumed_at`/独立表；
3. 确认 Save/Rollback 的记录方式（独立事件表 vs 新终态）；
4. 设计通过后再改 `tool-gateway.js`、`state-machine.js`、查询与测试；
5. 合成候选在临时副本验证 Apply/Save/Rollback 成功与失败路径；
6. 真实项目 Apply/Save 仍需单独授权。

当前未提交：本文件、`candidate-diff-provider.js` schema 约束、对应测试。
`281ec0a` 未推送；不覆盖第五次证据。
