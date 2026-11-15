# M5 Batch C1 补充验证报告（Review + Acceptance 事务边界）

> 日期：2026-11-16  
> 状态：**C1 补充验证完成；C1 待最终验收，C2 未实现**。  
> 基线：C1 提交 `1a0833f`；本补充修复 C1 的事务边界并增加真实 SQLite 并发/回滚验证。  
> 关联：`docs/M5_BATCH_C_GAP_REPORT.md`、`docs/M5_BATCH_C2_GAP_REPORT.md`、`docs/M5_AGENT_TOOL_RUNTIME_DESIGN.md`。

---

## 1. 本补充修正的问题

C1 初版存在两个事务边界风险：

1. `review()` 先提交，`ReviewAcceptanceService.capture()` 另开事务；Acceptance 插入失败会留下“Review 已改、Acceptance 缺失”的不一致窗口。
2. `ExecutionApprovalService.consume()` 虽然先做 Acceptance 校验，但需要确认它与条件 UPDATE 处于同一个事务边界；否则重新审阅可能在二者之间插入新 Acceptance。

本补充实现：

- 新增 `src/core/transaction.js`
  - `runInTransaction(db, fn)`
  - `isInTransaction(db)`
  - 如果当前连接已在事务中，服务加入外部事务，不重复 `BEGIN/COMMIT`；
  - 否则服务拥有 `BEGIN IMMEDIATE / COMMIT / ROLLBACK`。
- `EditService._tx()` 改为使用统一事务助手。
- `ReviewAcceptanceService.capture()` 使用统一事务助手。
- `ExecutionApprovalService.issue/consume/revoke` 使用统一事务助手。
- `consume()` 的 Acceptance 当前性校验、绑定校验和条件 UPDATE 在同一事务内完成。
- Server review API 用外部事务包住 `edit.review()` + `acceptance.capture()`。
- 新增架构门禁 `approval-issuer-boundary`：Agent/Runtime 不能直接签发 Execution Approval。

---

## 2. 事务所有权契约

```text
服务单独调用
  → 服务 BEGIN IMMEDIATE
  → 执行
  → COMMIT / ROLLBACK

服务在外部事务中调用
  → 检测 db.isTransaction === true
  → 直接加入
  → 不 COMMIT / ROLLBACK
  → 由外部事务所有者决定结果
```

约束：

- 不跨连接嵌套事务；独立连接是独立事务，只用于并发测试。
- `runInTransaction` 只支持同步回调；服务内部均为同步 SQLite 操作。
- 外部事务失败时，Review、Acceptance、Approval 消费一起回滚。

---

## 3. 补充验证

### C1-T1：Acceptance 插入失败 → Review 回滚

测试方式：

- 先用固定 acceptance id 创建一条 Acceptance；
- 在外部事务中执行 `review()` + 第二次 `capture()`，使用同一 id 制造真实 SQLite UNIQUE 插入失败；
- 验证 `edit_operations.review_status` 仍为全部 `pending`；
- 验证 `edit_proposals.status` 仍为 `proposed`；
- 验证 Acceptance 数量没有增加。

结果：**PASS**。

### C1-T2：独立连接重新审阅 → 旧 Approval 不可消费

测试方式：

- 连接 A 创建 Acceptance A 和 Apply Approval；
- 用独立 `openProject` 连接 B 执行重新审阅 + Acceptance B，并提交；
- 回到连接 A 消费旧 Approval；
- 期望 `APPROVAL_STALE`。

结果：**PASS**。

### C1-T3：外部事务加入

测试方式：

- 不手动 `BEGIN`，直接把 `edit.review()` 与 `reviews.capture()` 放入 `runInTransaction()`；
- 验证不出现 nested transaction 错误；
- 验证 review 状态与新 Acceptance 同时存在。

结果：**PASS**。

### C1-T1/T4：HTTP Review + Acceptance 原子回滚

测试方式：

- 在真实项目 DB 上创建 `BEFORE INSERT` 触发器，强制 Acceptance 插入失败；
- 启动真实 Server，POST `/api/documents/proposals/review`；
- 验证 HTTP 返回错误；
- 验证 `review_status` 全部保持 `pending`、proposal 状态保持 `proposed`；
- 验证 `/api/documents/approvals` 不存在（404），HTTP 不能直接签发 Approval。

结果：**PASS**。

### 架构门禁

新增 `approval-issuer-boundary`：

- `createExecutionApprovalService`
- `.issueApply(...)`
- `.issueSave(...)`

不得出现在 Agent/Runtime 等非受信组合根中；审批签发只能由受信宿主/审批 UI 组合根接入。C1 未提供 HTTP Approval 签发路由。

---

## 4. 测试结果

- `npm run test:approval`：**16/16 PASS**（含 4 个事务专项）
- `npm test`：**324/324 PASS**（C1 补充时；加入 C2.1 Schema 测试后当前为 **333/333**）
- `npm run test:docs`：**21/21 PASS**
- `npm run test:arch`：**2/2 PASS**
- `npm run arch:lint`：**PASS**

---

## 5. 未解决风险

- C1 Approval 仍然没有接入真实 Apply/Save Handler；当前只证明授权基础设施和事务边界。
- `ReviewAcceptanceService.capture()` 与 `edit.review()` 在服务层支持外部事务；调用方必须遵守 `runInTransaction` 契约，不能自行嵌套连接。
- 独立连接并发测试验证的是“已提交的新 Acceptance 不能被旧 Approval 消费”；没有证明两个连接同时写入时的锁等待/超时行为（SQLite busy_timeout 由项目连接设置）。
- Approval 消费等于授权已使用，不等于业务操作成功；C2 必须继续区分。
- Apply Intent、Save Receipt 关联、Save 幂等、Unknown Recovery 均未实现。

---

## 6. 结论

C1 的事务边界补充验证通过：

- Review 与 Acceptance 可以同事务提交/回滚；
- Approval 消费与 Acceptance 当前性检查在同一事务内；
- 外部事务契约明确；
- Agent/HTTP 无直接 Approval 签发入口。

C1 可冻结为“授权基础设施 + 事务边界通过”，但仍不是完整写操作安全闭环。下一步只进入 C2 差异核查与设计，不直接实现 C2。
