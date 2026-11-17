# M5.3-B — 整体集成验收报告（方案 A 收口）

> 日期：2026-11-17
> 状态：**方案 A 已批准；M5.3-B 整体冻结。**
> 范围：B1 工具与 Proposal、B2 Wait/Approval/Resume/Claim、B3 Apply/Verify/Save、B4 Kill/启动恢复
> 基线：B4.4 实现提交 `84c062e` + 集成修复提交 `c7df54d`

## 1. 结论摘要

- B1～B4 的测试证据完整，全量 602/602 通过。
- B4.4 的启动恢复、单实例、Kill 跨重启与宿主路由已接入生产 HTTP 组合根。
- 集成审计发现并修复了 3 个生产旁路：
  1. 手动编辑器保存绕过 Kill 门禁；
  2. Proposal Review 使用未接 SessionLifecycle 的组合根；
  3. Verify 路由绕过执行控制。
- 仍存在一个**架构边界**：生产 UI 的编辑路径是宿主直连 `EditService`，没有走 B2 Wait/Resume/Claim，也没有走 B3 ToolRuntime Handler/ResultVerifier。该 Agent 执行链目前只在库级组合根与测试中完整运行。

因此：

- 可以确认 **B4.4 与 B1～B4 的契约层测试**完成；
- 不能宣称 **生产 Agent 编辑工具链已完整接入 UI**；
- 是否将“宿主直连编辑路径”定义为 M5.3-B 的正式生产路径，需要签字决策。

## 2. 生产组合根审计

| 能力 | 生产 HTTP 组合根 | 状态 |
|---|---|---|
| B1 Proposal 创建/审阅 | `editServiceFor` / `protectedEditServiceFor` | 部分直连 |
| B2 Wait/Resume/Claim | 仅库级组合根与启动恢复；无 HTTP Agent 工具链 | 未接入生产 UI |
| B3 Apply/Verify/Save Handler | 仅库级组合根与测试；生产 UI 直连 `EditService` | 未接入生产 UI |
| C1 Review Acceptance | `protectedEditServiceFor` | 已接入 |
| C2/C3.1 Apply/Save | `protectedEditServiceFor.edit` | 已接入 |
| ResultVerifier | 仅 B3 Handler / ToolRuntime 路径 | 生产直连路径未调用 |
| B4 ExecutionControl | `protectedEditServiceFor` + Kill 路由 | 已接入 |
| B4 SessionLifecycle | Review/Save/Kill/启动恢复 | 已接入 |
| B4 启动恢复/单实例 | `openProject` + `startServer` | 已接入 |
| 手动编辑器保存 | `/api/documents/save` → `DocumentService.save` | Kill 门禁已补，仍不走 Approval |

### 2.1 两条编辑路径

```text
生产 UI 宿主直连：
  Proposal → Review Acceptance → Apply Approval → EditService.applyWithApproval
  → Verify → Save Approval → EditService.saveWithApproval
  → C3.1 Version/Receipt；不经过 B2 Wait/Claim、B3 Handler、ResultVerifier

Agent 工具链：
  AgentRuntime → Wait → Approval → Resume → Claim
  → B3 Handler → ResultVerifier → settle
  → 目前由库级组合根与测试覆盖，未接入 UI
```

这两条路径共享 C1/C2/C3.1、Approval ledger、ExecutionControl 和 SessionLifecycle，但不是同一条执行链。

## 3. 本次修复

| ID | 问题 | 修复 |
|---|---|---|
| INT-F01 | `/api/documents/save` 可在 Kill 后继续写用户文件 | 增加 `executionControl.assertExecutionAllowed`；返回 `PROJECT_EXECUTION_BLOCKED` |
| INT-F02 | `/api/documents/proposals/review` 使用未接 SessionLifecycle 的 EditService | 改用 `protectedEditServiceFor`，统一 Review + Acceptance + 清理钩子 |
| INT-F03 | `/api/documents/edit-transactions/verify` 可在 Kill 后继续写验证证据 | 增加执行控制门禁 |

新增证据：

- `M5.3-B-INT-01`：生产 Review rejected 后 Session 自动关闭并写入 cleanup task。
- B4.4-10：Kill 后手动保存返回 409 `PROJECT_EXECUTION_BLOCKED`，目标文件字节不变。

## 4. 未修复的架构边界

### INT-F04：生产 Agent 工具链未接入 UI

- `src/server.js` 没有创建 Wait、Resume、Claim 或 B3 Handler 的 HTTP 路由。
- `createAgentRuntime` 在 `/api/ask`、`/api/ask/stream` 中未注入 `toolRuntime`、`waitService`、`executionControl`。
- B3 Handler/ResultVerifier 只在测试组合根与 `createDocumentToolRuntime` 中出现。
- 生产 UI 的 Apply/Save 直接调用 `EditService`，不产生 B2 Wait，不产生 B3 ExecutionClaim。

影响：

- B2/B3 的契约与测试成立，但生产 UI 并未使用该链。
- Kill 路由可以取消 Wait，但生产 UI 不创建 Wait；它仍通过 Approval/ExecutionControl 门禁保护直连 Apply/Save。
- 不能把 B3 测试证据扩大解释为“生产 Agent 编辑链已上线”。

## 5. 契约与数据一致性

| 项 | 结果 |
|---|---|
| 迁移 42～47 | 42 Wait/control；43 execution claim；44 kill 时间；45 approval generation；46 session cleanup；47 boot recovery |
| 错误码 | `PROJECT_EXECUTION_BLOCKED`、`STALE_EXECUTION_GENERATION`、`PROJECT_BOOT_RECOVERY_FAILED`、`PROJECT_BOOT_RECOVERY_CONFLICT` 保持一致 |
| Approval | 签发、消费、撤销、generation 绑定共享同一服务 |
| C3.1 | 未修改协议；Apply/Save 仍走 `applyWithApproval` / `saveWithApproval` |
| Session | 生产 Review/Save/Kill/启动恢复共享 SessionLifecycle |
| Token | 新增路径无明文 token 持久化 |

## 6. 测试证据

```text
test:b4-startup   12/12
npm test          602/602
test:docs         21/21
arch:lint         PASS
```

- E16-01～07：真实子进程 SIGKILL 与启动恢复。
- B4.4-01～21：单实例、boot 门禁、Kill 恢复、Claim 分类、路由、健康检查。
- M5.3-B-INT-01：生产 Review 清理钩子。
- B4.4-10：生产 Kill 后手动保存被拒绝。

## 7. 未完成能力（明确不宣称）

- Agent Wait/Resume/Claim 与 B3 Handler 的生产 UI 接线。
- 用户级 Wait/Run 主动取消 API。
- UI Kill 面板。
- 真实 Provider 验证。
- 发布级 Token 日志审计。
- C4 多文件与组审批。

## 8. 方案 A 决策

已选择**方案 A**：

- 生产 UI 的正式路径是宿主直连 EditService；
- B2/B3 作为 Agent 执行契约保留；
- B2/B3 Agent 工具链生产 UI 接线列为未完成架构边界；
- 不在本轮追加接线，不扩大 B4 之后的实施范围。

不得表述：

- “B3 生产 Agent 编辑链已上线”；
- “生产 UI 编辑已经经过 Wait/Resume/Claim”；
- “生产 UI 编辑已经经过 B3 Handler 和 ResultVerifier”；
- “M5.3-B 已完成 Agent 工具链生产接线”。

可以表述：

- M5.3-B 完成了 Agent 写执行后端能力及安全事务基础设施；
- 生产 UI 编辑路径已接入统一执行控制与文件安全事务；
- Agent 工具执行链已通过库级集成验证，生产 UI 接线尚未完成。

## 9. 冻结依据

正式整体冻结以 `docs/M5_3_B_TOTAL_REPORT.md` 与 `docs/M5_3_B_FREEZE.md` 为准。

后续 Agent 工具链生产接线应独立规划、单独设计评审，不与 M5.3-B 冻结绑定。C4 暂不启动。
