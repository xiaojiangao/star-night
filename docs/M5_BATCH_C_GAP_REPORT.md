# M5 Batch C 差异报告（设计 vs 现有实现）

> 日期：2026-11-16  
> 状态：**差异报告已通过架构评审；C1 已按批准方案实现（Schema + 服务层）；C2–C4 未实现**。  
> 基线：`65e61f9 feat：M5.2 只读 Tool Runtime`（Batch B）；C1 实现另见 C1 提交。  
> 目标：在开始写操作前，明确现有 EditService / DocumentService / ToolGateway / M4 API 与 M5 v0.2 设计的差异，以及必须先拍板的 Schema 变更。

### 评审后决策（2026-11-16）

| 变更 | 决策 |
|---|---|
| `execution_approvals` | 批准新增，C1 已实现 |
| `edit_review_acceptances` | 批准新增，C1 已实现 |
| `edit_transactions.apply_approval_id/save_approval_id` | 批准新增，C1 已实现 |
| `document_save_receipts.transaction_id` / 唯一约束 | 原则批准，C2 实现 |
| `edit_transactions.save_receipt_id` | 暂缓 |
| `edit_transactions.tool_call_id` | 不批准 |
| `work_packages` / `work_package_files` | 暂缓，C4 再决定 |

C1 只实现 Schema、ReviewAcceptanceService、ExecutionApprovalService、原子消费、身份注入与测试；**未注册 Apply/Save Handler，未修改 DocumentService 文件写入，未实现 C2–C4**。

---

## 1. 结论

Batch C **不能把 M5 v0.2 文档直接翻译成 Handler**。现有代码提供了可靠的基础，但以下四个事实会直接影响实现：

1. 当前 Apply / Save 只有服务调用，没有**持久化的执行授权**；Review 的逐项状态也不是独立的 Review Acceptance。
2. `tool_calls` 的旧审批令牌**没有一次性消费标记**，且只支持 `SPECS` 中的 `file.write` / `net.fetch`，不能直接承载 `document.apply` / `document.save`。
3. Save 的“文件已替换、数据库未提交”窗口存在，`EditService.recover` 可部分对账，但**未接入启动流程**，也没有使用 `document_save_receipts` 作为对账依据。
4. 现有 EditService 只支持单文件提案/事务，没有多文件 Work Package；M4 UI 也只有单事务 Apply / Save。

因此建议：

```text
先评审本差异报告与 Schema 变更方案
  → C1 双授权
  → C2 幂等与 Unknown Recovery
  → C3 TOCTOU / 业务核验
  → C4 多文件
```

本轮**不进入 C1 实现**。

---

## 2. 已核实事实

### 2.1 DocumentService

`src/core/document-service.js`

| 事实 | 现状 |
|---|---|
| 文件写入口 | `DocumentService.save()`，编辑模式会话 + 基础版本校验 |
| 保存顺序 | `atomicReplace()` 先替换磁盘文件，再执行 SQLite 事务（版本、session history、save receipt） |
| 原子替换 | `atomicReplace(file, buffer, expectedHash)`：临时文件 + fsync + rename；rename 前重新读取文件并比较 `expectedHash` |
| 失败恢复 | DB 事务失败时尝试用旧 buffer 恢复旧文件；恢复失败抛 `SAVE_RECOVERY_FAILED` |
| Save Receipt | `document_save_receipts` 在 DB 事务内写入，字段：`session_id/document_id/version_id/content_hash/bytes/status/created_at` |
| Receipt 约束 | **没有** `transaction_id`，**没有**唯一约束（除主键） |
| 路径检查 | `resolveWorkspaceFile()`：realpath + 相对路径 + symlink 拒绝；但它是入口检查，不是执行时文件身份检查 |
| 文件身份 | 无 dev/ino/Windows file ID；`atomicReplace` 只校验内容 hash |

结论：Save 已有“内容 hash 乐观校验 + 原子替换”，但没有完整的执行意图、文件身份和 Receipt 对账。

### 2.2 EditService

`src/core/edit-service.js`

| 方法 | 当前行为 | 与设计差异 |
|---|---|---|
| `review()` | 更新 `edit_operations.review_status`/reviewer/at；proposal 状态 `reviewing/rejected` | 没有独立 Review Acceptance ID/hash；reviewer 来自 API body |
| `apply()` | 从 operations 取当前 accepted；`_assertBaseCurrent`；写 `.startnight/edit-transactions/<id>/working.bin`；然后插入 `edit_transactions` | 没有 Execution Approval；工作副本先写、DB 后记，崩溃会留 orphan；没有 apply 执行意图 |
| `verify()` | 从 base 重算 accepted ops；检查 working hash/content/format/evidence；写 `edit_verifications` | 业务核验已存在；但路径读取为直接 `path.join`，未统一走安全路径 |
| `save()` | 要求 `verified`；置 `saving`；调用 `DocumentService.save`；再置 `saved` | 没有独立 Save Approval；`saving` 崩溃依赖 `recover`；没有 receipt/transaction 关联 |
| `recover()` | 处理 `saving/save_failed`；磁盘=base → retry_save；磁盘=working 且存在版本 → mark_saved；否则 recovery_required | 未接入启动/服务入口；**不检查 `document_save_receipts`**；不处理 `preparing/applied` 的 apply 崩溃 |

### 2.3 数据库

`src/core/db.js`

| 表 | 关键字段/缺口 |
|---|---|
| `edit_proposals` | `proposal_hash`、`status`、`task_id`、`work_package_id`、`expires_at`；无 review acceptance 字段 |
| `edit_operations` | `review_status`、`reviewed_by`、`reviewed_at`；可作为审阅事实，但没有独立 acceptance 记录 |
| `edit_transactions` | `accepted_operations`、`working_content_hash`、`working_snapshot_path`、`status`、`verification`、`saved_version_id`、`idempotency_key`；**无 apply/save approval ID、无 save receipt ID、无 tool_call ID** |
| `edit_verifications` | `transaction_id/status/evidence/verified_by/created_at`；无唯一约束，保留历史 |
| `document_save_receipts` | 无 `transaction_id`、无业务唯一键；不能直接判断“某次编辑事务只保存一次” |
| `document_versions` | 有 `document_id/version_number/content_hash/source`；无 `transaction_id` |
| `tool_calls` | 有 `approval_hash/approval_identity/approval_device_id/expires_at`；**无 `used_at`、无 proposal/transaction/content 绑定、无 queued 时间** |
| `agent_runs` / `steps` | `run_id` 可关联 `tool_calls.run_id`；当前没有 `agent_steps` 表；不要为 C1 新增平行步骤表 |

### 2.4 ToolGateway 审批

`src/core/tool-gateway.js`

- `createApproval()` 只对 `SPECS` 中的工具生效，当前是 `file.read/file.write/net.fetch`。
- 审批记录写入 `tool_calls`：`approval_hash`、identity、device、expires_at。
- `approve()` 把 `awaiting_approval → approved`。
- `_consumeApproval()` 校验 token/参数/绑定/过期，但把状态更新回 `approved`，**没有 `used_at`，同一 approvalId 在过期前存在重复消费风险**。
- `execute()` 另建一条执行 `tool_calls`，审批行与执行行分离。
- Batch B 新增 `beginCall/finishCall/denyCall` 审计桥，但没有定义写工具审批。

结论：旧审批不能直接作为 `document.apply/save` 的一次性执行授权。

### 2.5 M4 API / UI

`src/server.js`、`renderer/src/App.tsx`

| 端点 | 当前行为 | 缺口 |
|---|---|---|
| `/api/documents/proposals/review` | body 直接传 `decisions/reviewer` | reviewer 可伪造；没有 review acceptance 审计事件 |
| `/api/documents/proposals/apply` | body 只有 `proposalId/idempotencyKey` | 没有 Execution Approval token；不能证明用户授权执行 |
| `/api/documents/edit-transactions/verify` | body 只有 `transactionId` | 可接受；Verifier 独立性仍需身份约束 |
| `/api/documents/edit-transactions/save` | body 只有 `transactionId/sessionId` | 没有独立 Save Approval；UI 按钮点击即保存 |
| UI | 用户接受 Diff 后点“应用”/“保存” | Apply/Save 没有二次授权交互或持久化令牌 |

### 2.6 Batch B Runtime

`src/core/tool-runtime.js`

- 已实现 ToolContext、权限/scope、输入/输出 schema、超时/取消、并发、审计、结果标准化。
- `allowedTools` 默认只有六个只读工具；`sideEffect !== 'read'` 直接拒绝。
- 写工具没有定义、没有 Handler、没有审批流程。
- `ToolRuntime` 的审计通过 `ToolGateway.beginCall/finishCall/denyCall` 复用 `tool_calls`；写调用可以复用该桥，但需要额外的业务事务关联。

---

## 3. C1：双授权差异

### 3.1 Review Acceptance

现状：

- `edit_operations.review_status` 是逐项审阅事实。
- `review()` 允许在 `proposed/reviewing` 状态修改决定。
- 没有 `reviewAcceptanceId`、没有 acceptance hash、没有独立审阅审计事件。
- reviewer 来自 HTTP body，不是宿主身份。

结论：

- 可以**不新增表**，由服务端计算：

```text
reviewAcceptanceHash =
  sha256(proposalHash + canonical(sorted acceptedOperationIds) + reviewer + reviewedAt)
```

- `document.get_proposal` 返回该 hash/ID（可由服务端临时生成并持久化到 audit_log）。
- Apply 必须重新计算并与令牌绑定值一致；review 改变后旧令牌失效。
- 建议在 `audit_log` 追加 `document.review.accepted` 事件。
- 如果要“审阅记录本身可查询/可重放”，建议新增 `edit_review_acceptances` 表；这会修改 Schema，需单独评审。

### 3.2 Execution Approval

现状：不存在。

必要绑定（按设计）：

```text
Apply:
  kind=apply
  proposalHash
  acceptedOperationsHash / acceptedOperationIds
  expectedDocumentVersion (= proposal.base_version_id)
  identity + deviceId
  expiresAt
  one-time usedAt

Save:
  kind=save
  transactionId
  expectedVersionId
  contentHash
  identity + deviceId
  expiresAt
  one-time usedAt
```

### 3.3 推荐存储方案（需评审）

**推荐：新增 `execution_approvals` 表，而不是继续扩 `tool_calls`。**

理由：

- `tool_calls` 是调用账本，不是授权账本；混用会使状态机继续复杂化。
- 旧审批缺少 `used_at` 和目标绑定，直接复用必须改状态机/列，风险更高。
- 独立表可以用原子 `UPDATE ... WHERE used_at IS NULL AND expires_at > now` 实现一次性消费。
- 不新增“第二套事务”：它只存授权，不存文件事务。

建议字段：

```sql
execution_approvals (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  kind TEXT NOT NULL,                -- apply | save | project-check
  tool_name TEXT NOT NULL,
  proposal_id TEXT,
  transaction_id TEXT,
  proposal_hash TEXT,
  accepted_operations TEXT,          -- canonical JSON
  accepted_operations_hash TEXT,
  expected_version_id TEXT,
  content_hash TEXT,
  identity TEXT NOT NULL,
  device_id TEXT,
  issued_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  used_call_id TEXT,
  status TEXT NOT NULL
)
```

原子消费必须使用 `UPDATE ... SET used_at=?, used_call_id=?, status='used' WHERE id=? AND used_at IS NULL AND expires_at > ?`，并检查 `changes === 1`。

**可选/后续：** `edit_transactions` 增加 `apply_approval_id`、`save_approval_id`、`save_receipt_id`、`tool_call_id`；用于把事务、Receipt、调用账本串起来。是否本轮加，需评审。

**不建议：** 给 `tool_calls` 增加 `proposal_hash`、`content_hash`、`used_at` 等一列列；会把调用账本变成混合状态。

### 3.4 C1 验收

- Apply 无 Review Acceptance → 拒绝。
- acceptedOperationIds 与审阅记录不一致 → 拒绝。
- Apply 无 Execution Approval / 令牌过期 / 已使用 → 拒绝。
- Save 无独立 Execution Approval / 复用 Apply 令牌 → 拒绝。
- 两次并发消费同一令牌只有一个成功。
- Review 后修改决定，旧令牌失效。
- Agent 无法通过 HTTP body 伪造 reviewer/appliedBy；身份来自宿主上下文。
- 审计记录可查 Review/Approval/consumption。

---

## 4. C2：幂等与 Unknown Recovery 差异

### 4.1 Apply 崩溃窗口

现状：

```text
apply:
  _assertBaseCurrent
  atomicWrite(working.bin)
  INSERT edit_transactions(status=applied)
```

崩溃点：`working.bin` 已写、`edit_transactions` 未插入。

结果：孤儿工作副本，没有事务记录；无法从 DB 知道曾尝试 Apply。

建议：

- 先持久化 Apply Intent（可在 `edit_transactions` 插入 `preparing` 状态，带 working path/hash），再写 working；写完更新 `applied`。
- 崩溃恢复扫描 `preparing`：文件存在且 hash 匹配 → 补 `applied` 或标记 recovery；否则 failed/recovery_required。
- 这可由现有 `edit_transactions` 状态值实现，不一定新增表；需要确认状态值不被现有 UI 误用。

### 4.2 Save 崩溃窗口

现状：

```text
save:
  transaction.status = saving
  DocumentService.save:
     atomicReplace(file)
     DB transaction: version + history + save receipt
  transaction.status = saved
```

崩溃点 A：文件已替换，DB 事务未提交 → 无 version、无 receipt；`recover` 看到磁盘=working、无 version → `recovery_required`。
崩溃点 B：文件已替换，DB 事务已提交 → 有 version/receipt；`recover` 按 hash 找到 version → `mark_saved`。
崩溃点 C：文件未替换，状态=saving → `recover` 看到磁盘=base → `retry_save`。

缺口：

- `recover` 未使用 `document_save_receipts`。
- `document_save_receipts` 没有 transaction/idempotency 绑定。
- `recover` 未接入启动/项目打开。
- 没有“同一 Save 请求重复提交”的持久化幂等键；目前只有 `saved` 状态幂等。
- `tool_calls` 没有写调用的 transaction 关联，无法在调用账本里对账。

建议：

- `document_save_receipts` 增加 `transaction_id`（并考虑唯一约束）；或新增 `save_receipt_id` 到 `edit_transactions`。
- `EditService.save` 接收并持久化 `idempotencyKey`，与 transaction 绑定；重复请求返回已有结果。
- 增加 `recoverPending()`，在项目打开/服务启动时扫描 `preparing/applied/saving/save_failed`，执行对账；不确定必须 `recovery_required`。
- 对账顺序：transaction → version → receipt → 文件 hash/身份；不能只看内存 callId。
- 写工具 `ToolRuntime` 返回 `unknown`/`timeout` 时，必须保留底层事务，后续由 `recoverPending` 对账，不得直接重试。

### 4.3 状态机

现有 `tool_call` 状态：

```text
awaiting_approval → approved → executing → succeeded/failed/unknown
unknown → succeeded/failed
```

没有 `queued`、`cancelled`、`reconciled`。

建议：

- **不扩展 `tool_calls` 状态机**；`queued` 与 queue duration 写入 `audit_log`，`timeout/cancelled` 持久化为 failed + error code。
- `unknown` 对账后回到现有 succeeded/failed；`reconciled` 作为审计/结果标记，不作为新状态。
- 若确实需要持久化 queued/used 状态，必须单独提交状态机变更方案，等待评审。

---

## 5. C3：TOCTOU 与业务核验差异

### 5.1 现状安全点

- `DocumentService.resolveWorkspaceFile()`：realpath、相对路径、symlink 拒绝。
- `atomicReplace()`：rename 前重新读取并校验 expected hash。
- `EditService.apply()`：写入 `.startnight` 工作副本，不直接写用户文件。
- `EditService.verify()`：从 base 重算 accepted ops、检查 working hash/content/format/evidence。
- `EditService.save()`：要求 verified，调用 DocumentService。

### 5.2 缺口

1. `EditService._assertBaseCurrent()` 使用 `path.join(root, document.rel_path)` 直接读，没有走 `_safePath`/lstat；文件被替换为 symlink/junction 时存在风险。
2. `atomicReplace()` 只复核内容 hash，没有文件身份（dev/ino/Windows file ID）；检查与 rename 之间仍是竞态窗口。
3. Windows 的 reparse point / junction / hard link 没有显式识别和测试。
4. `EditService.verify()` 读取 working snapshot 路径来自 DB；没有重新验证路径仍在 `.startnight` 下。
5. Save 的版本/Receipt 没有和 `transactionId` 绑定；业务核验存在但链路不完整。
6. M4 审批等待后没有写入前“再验证”；C1 令牌过期/文件变化必须在 Apply/Save 执行前再次检查。

### 5.3 建议

- 统一的 `resolveWritableTarget()`：realpath + lstat + file identity + symlink/reparse 拒绝；每次读到写、写前、rename 前调用。
- 无法可靠证明文件身份时 **fail closed**，进入 `RECOVERY_REQUIRED`。
- `EditService._assertBaseCurrent` 改用安全解析；`verify` 校验 working snapshot 路径。
- Apply 核验 working hash；Verify 核验 `edit_verifications`；Save 核验 `document_versions` + `document_save_receipts`。
- C3 独立故障注入：审批等待期间替换 symlink/junction、原子替换前替换目标、外部修改、文件身份变化。

---

## 6. C4：多文件事务差异

现状：

- `edit_proposals` 有可选 `task_id`/`work_package_id`，但没有 Work Package 表/状态。
- `edit_transactions` 是单文件事务；没有 work package ID/聚合状态。
- M4 UI 每个标签单独 proposal/apply/save；没有多文件提交/汇总。
- `EditService` 没有多文件编排；`ToolRuntime` 只读。

结论：现有模型不能直接表达“任务级 PARTIAL”。

建议（需评审）：

- 每个文件独立 `proposal/transaction/version`，不引入跨文件 ACID。
- 同一文件 Apply/Verify/Save 串行；不同文件受控并发。
- 任务级状态可以先由编排层计算并返回：`succeeded | partial | failed | recovery_required`；成功文件保留，失败文件保留原文件 + 工作副本。
- 若需要重启后恢复任务级状态，必须新增 `work_packages`/`work_package_files` 或使用现有 `jobs` 的 payload/result 承载；这是一个 Schema/模型决定，不能由 C4 Handler 临时发明。
- 建议 C4 先使用 `workPackageId` + 服务级编排，**暂不新增任务表**；等 Task Workspace（M6）再接持久化工作包。
- M4 UI 需要多文件选择、批量审阅、按文件 Apply/Verify/Save、汇总 PARTIAL；否则 C4 只有后端。

---

## 7. 建议的变更方案（等待评审）

### 7.1 必须评审的 Schema

| 变更 | 必要性 | 说明 |
|---|---|---|
| `execution_approvals` 新表 | **C1 强烈建议** | 一次性、原子消费、绑定 proposal/transaction/version/hash |
| `document_save_receipts.transaction_id` + 唯一约束 | **C2 建议** | 证明某事务只产生一个成功 Receipt |
| `edit_transactions.apply_approval_id/save_approval_id/save_receipt_id/tool_call_id` | **C2/C3 建议** | 串联事务、审批、保存凭证、调用账本 |
| `edit_review_acceptances` 新表 | 可选 | 若要独立、可查询的审阅接受记录；否则用 hash + audit_log |
| `work_packages`/`work_package_files` | **C4 决定项** | 若需要重启后任务级 Partial；否则 C4 只做内存编排 |

### 7.2 不建议的变更

- 不新增 `tool_calls` 的 `queued/cancelled/reconciled` 状态。
- 不把 `tool_calls` 扩成审批 + 事务 + 文件三合一的超级表。
- 不新增第二套“编辑事务”表；复用 `edit_transactions`。
- 不把 M4 Apply/Save 的现有语义直接改成新的 Handler 而不保留兼容 API。

### 7.3 如果 Schema 变更不获批

仍可先做 C1 的**服务层契约与测试**：

- 计算 `reviewAcceptanceHash`（无表）。
- 引入 `ExecutionApprovalService` 接口，存储实现可先为内存/审计事件（仅测试，不可生产）。
- 明确 C1 生产门禁未通过，不得宣称写操作安全完成。

但不建议把内存审批当作生产实现。

---

## 8. 故障注入矩阵（C1–C4）

| 场景 | 目标批次 | 预期 |
|---|---|---|
| Apply 令牌过期 | C1 | 拒绝 |
| 同一 Apply 令牌重复使用 | C1 | 第二次拒绝，原子消费 |
| 部分接受但提交全部 ops | C1 | 拒绝 |
| Apply 中途取消 | C2 | 不误报成功；保留/恢复工作副本 |
| Save 文件已写、DB 未提交，进程崩溃 | C2 | 重启对账；不重复写、不造版本 |
| Save 成功后重复请求 | C2 | 返回已有版本，不产生第二版本 |
| Save 等待审批期间外部修改 | C1/C3 | 审批失效/冲突 |
| 文件路径被替换 symlink/reparse | C3 | 拒绝写入 |
| Verify 失败后 Save | C3 | 拒绝 |
| 同一文件并发写入 | C3/C4 | 串行或冲突 |
| 多文件一个失败 | C4 | 任务 PARTIAL，其他成功文件保留 |
| Handler 超时但底层仍在运行 | C2 | 不释放写资源；UNKNOWN/对账 |

C2 的崩溃测试必须使用**子进程真实终止 + 重启**，不能用同一进程内抛异常替代。

---

## 9. 建议实施顺序

```text
0. 评审本报告 / Schema 变更方案
1. C1 审批服务 + Review Acceptance + 测试（不接真实写 Handler）
2. C2 执行意图 + 幂等 + recoverPending + 崩溃注入
3. C3 写 Handler + 文件身份/TOCTOU + Apply/Verify/Save 核验
4. C4 多文件编排 + UI + Partial 恢复
5. 全量验收后才允许 M5.3
```

C1 不通过，不进入 C2；C2 不通过，不接 Apply/Save 真实写；C3 不通过，不宣称写操作安全；C4 不通过，不宣称多文件任务完成。

---

## 10. 当前状态

- 本文主体是**差异报告与变更方案**；C1 已按评审决定实现。
- C1 已实现 Schema 34、`edit_review_acceptances`、`execution_approvals`、`apply_approval_id/save_approval_id`、双授权服务与测试。
- C1 **未**修改 `tool_calls` 状态机、DocumentService 文件写入、Apply/Save Handler 或 C2–C4。
- Batch B 基线：`65e61f9`；C1 完成后全量 324/324、docs 21/21、arch lint PASS。
- 仍需后续评审：Save Receipt transaction 关联、C4 工作包持久化方式。
- C1 验收通过后才进入 C2。
