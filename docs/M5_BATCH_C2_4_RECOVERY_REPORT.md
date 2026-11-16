# M5 Batch C2.4 — API 审批收口与统一 Recovery Service

> 日期：2026-11-16
> 前置：C2.3 评审通过
> 范围：生产执行入口收口 + 启动恢复 / ToolCall 对账。不包含 C3 文件身份、C4 多文件、M5.3。

## 1. 结论

C2.4 分两部分完成：

### 1.1 API 审批收口

- HTTP Apply 只能走 `EditService.applyWithApproval()`，缺 Approval 直接 `428`。
- HTTP Save 只能走 `EditService.saveWithApproval()`，缺 Approval 直接 `428`。
- 旧的 `apply()` / `save()` 改名为 `applyUnapproved()` / `saveUnapproved()`，名字本身表明用途，生产路径不可误调。
- 新增受信签发组合根 `src/core/approval-issuer.js`，`arch-lint` 的 `approval-issuer-boundary` 只允许它和 `execution-approval-service.js` 签发 Approval。
- 新增端点：
  - `POST /api/documents/proposals/apply-approval`
  - `POST /api/documents/edit-transactions/save-approval`
- UI 的“应用”“保存”按钮先申请 Approval，再带 `approvalId` + `approvalToken` 调用受保护接口。
- 测试里旧的直接调用全部改为显式 `applyUnapproved()` / `saveUnapproved()`。

### 1.2 Recovery Service

新增 `src/core/recovery-service.js`：

```text
扫描 edit_transactions(status IN preparing / saving / save_failed)
  → preparing：recoverApply()
  → saving / save_failed：recover()
  → 核对 Transaction / Version / Receipt / 文件 Hash
  → 收敛关联 ToolCall
  → 扫描孤儿 executing ToolCall
  → 全部写入 hash-chain 审计
```

规则：

- 已完成的操作不重复执行。
- 不重复消费 Approval。
- ToolCall 不长期停留在 `executing`。
- 证据不足 → `recovery_required`，不猜成功。
- 重复运行幂等：已终态事务不再处理。
- 每次恢复决策写 `recovery.transaction` / `recovery.toolcall` / `recovery.run` 审计。

接入：

- 打开/索引项目时（`POST /api/index`）先执行一次恢复。
- 手动：`POST /api/recovery/run`。

## 2. 代码变更

| 文件 | 变更 |
|---|---|
| `src/core/edit-service.js` | `apply`/`save` 改名 `applyUnapproved`/`saveUnapproved` |
| `src/core/approval-issuer.js` | 新增受信签发组合根 |
| `src/core/recovery-service.js` | 新增统一恢复与 ToolCall 对账 |
| `src/server.js` | 受保护 Apply/Save、Approval 端点、恢复接入与手动端点 |
| `renderer/src/App.tsx` | 应用/保存前申请 Approval |
| `scripts/arch-lint.mjs` | `approval-issuer-boundary` 允许审批组合根 |
| `tests/edit-service.test.mjs` | API 全流程改为先申请 Approval |
| `tests/approval-service.test.mjs` | 显式使用 `applyUnapproved` |
| `tests/recovery-service.test.mjs` | 新增 4 个恢复用例 |
| `package.json` | 新增 `test:recovery` |

## 2.1 分部分验收记录

| 交付部分 | 验收项 | 证据 |
|---|---|---|
| API 审批收口 | 缺 Approval 的 Apply/Save 返回 428 | `tests/edit-service.test.mjs` API 全流程 |
| API 审批收口 | 旧入口不可从生产路径到达 | `applyUnapproved` / `saveUnapproved` 命名 + `approval-issuer-boundary` lint |
| API 审批收口 | UI 先申请再执行 | `renderer/src/App.tsx`；M4 UI 测试与 DeepSeek smoke |
| Recovery Service | preparing 恢复 | `C2.4-01` |
| Recovery Service | saving 恢复与 ToolCall 收敛 | `C2.4-02` |
| Recovery Service | 缺 Receipt 不伪造成功 | `C2.4-03` |
| Recovery Service | 孤儿 ToolCall 对账与幂等 | `C2.4-04` |
| Recovery Service | 审计与重复运行 | 同组用例断言 `recovery.*` 记录与第二次扫描为 0 |

## 3. 测试

```text
npm run test:recovery   4/4
npm test                346/346
npm run test:docs       21/21
npm run test:arch       2/2
npm run arch:lint       PASS
```

C2.4 覆盖：

- preparing 崩溃恢复：不重复执行，ToolCall 收敛为 failed，审计链有记录。
- saving 崩溃恢复：回到 `verified`，旧 ToolCall 标 failed 并提示需要新 Approval。
- 文件已替换但 Receipt 缺失：`recovery_required`，不补证据。
- 已完成事务的孤儿 `executing` ToolCall：对账为 `succeeded`；再次运行无动作。
- 重复恢复幂等。

## 4. 仍然存在的风险

1. **跨进程 / 跨连接并发恢复未做锁竞争测试。** 当前依赖单写者调度与条件状态更新；SQLite busy 行为留待后续。
2. **文件身份与 TOCTOU 属于 C3。** rename 前复核 Hash 仍存在检查与替换之间的窗口。
3. **`tool_calls` 状态机未修改**；恢复只通过 `finishCall` 收敛，不新增状态。
4. **Approval token 通过本地 HTTP 返回给 UI**，不落库、不写日志；生产环境仍建议 HTTPS。
5. **恢复只在项目打开与手动调用时触发**，没有后台周期扫描。

## 4.1 风险登记为后续验收门槛

| 风险 | 门槛 | 归属 |
|---|---|---|
| 跨进程并发恢复未验证 | 两个独立进程同时恢复同一事务：只能有一个有效状态迁移；不重复执行、不重复审计、不错误收敛 ToolCall | C3 开工前（前置验收） |
| 文件身份 / TOCTOU | 路径相同但文件身份不同必须拒绝；检查与替换之间的窗口必须有确定性测试与明确残余风险说明 | C3 |
| Windows 文件系统差异 | 文件占用、句柄、只读、长路径、junction、替换失败、异常退出后的恢复逐项验证 | C3 |
| 没有周期恢复 | 暂不阻塞；项目打开 + 手动触发已覆盖当前场景 | 观察项，不设门槛 |

单写者调度只约束单个进程内的写入，**不等于跨进程单写者**；条件状态更新能减少冲突，但不能替代并发测试。

## 5. 工程纪律

- 未修改迁移 35。
- 未进入 C3 / C4 / M5.3。
- 未降低任何既有断言。
- 未把同进程异常当作真实崩溃证据；真实崩溃证据仍在 C2.2 / C2.3 的子进程用例中。
