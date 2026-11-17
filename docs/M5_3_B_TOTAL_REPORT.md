# M5.3-B — 总验收报告

> 日期：2026-11-17
> 状态：**PASS — 方案 A 整体验收通过，允许冻结**
> 范围：B1、B2、B3、B4.1～B4.4
> 基线提交：`84c062e`（B4.4 实现）、`c7df54d`（生产旁路修复与集成审计）
> 冻结文档：`docs/M5_3_B_FREEZE.md`

## 1. 总体验收结论

M5.3-B 在以下边界内通过验收：

- Agent 写执行后端能力与安全事务基础设施已完成；
- 生产 UI 编辑路径采用宿主直连 `EditService`，已接入 Approval、ExecutionControl、SessionLifecycle 与 C3.1 文件事务；
- B2/B3 Agent 工具执行链已通过库级组合根与测试验证；
- B2/B3 Agent 工具链尚未接入生产 UI，这是已确认的架构边界，不是本轮缺陷；
- Kill Switch 整体产品能力仍不完整，不能宣称整体可用。

## 2. 已完成能力

| 阶段 | 能力 | 状态 |
|---|---|---|
| B1 | 文档工具目录、Proposal、Review Acceptance | 完成 |
| B2 | Wait/Grant/Resume/Execution Claim、进程身份、旧 Wait 过期 | 完成 |
| B3 | Apply/Verify/Save Handler、ResultVerifier、恢复分类 | 完成 |
| B4.1 | 项目执行控制、generation、Approval 原子撤销 | 完成 |
| B4.2 | Wait/Approval/Resume/Claim/Handler generation 门禁 | 完成 |
| B4.3 | Session 生命周期、deferred-close、失败重试 | 完成 |
| B4.4 | 启动恢复、单实例、Kill 跨重启、宿主路由、健康检查 | 完成 |
| 集成 | 生产手动保存/Verify Kill 门禁、Review 清理钩子 | 完成 |

## 3. 两条生产路径（正式定义）

### 3.1 生产 UI 编辑路径

```text
Proposal
  → Review Acceptance
  → Apply Approval
  → EditService.applyWithApproval
  → Verify
  → Save Approval
  → EditService.saveWithApproval
  → C3.1 Version/Receipt
```

共享：

- C1 Review Acceptance；
- C2/C3.1 Apply/Save 事务；
- Execution Approval ledger；
- ExecutionControl generation/Kill 门禁；
- SessionLifecycle。

不经过：

- B2 Wait/Resume/Claim；
- B3 ToolRuntime Handler；
- ResultVerifier。

### 3.2 Agent 工具执行路径

```text
AgentRuntime
  → Wait
  → Approval
  → Resume
  → Execution Claim
  → B3 Handler
  → ResultVerifier
  → settle
```

状态：**库级组合根与测试中完整运行；生产 UI 尚未接线。**

### 3.3 禁止与允许的表述

不得表述：

- B3 生产 Agent 编辑链已上线；
- 生产 UI 编辑已经经过 Wait/Resume/Claim；
- 生产 UI 编辑已经经过 B3 Handler 和 ResultVerifier；
- M5.3-B 已完成 Agent 工具链生产接线。

允许表述：

- M5.3-B 完成了 Agent 写执行后端能力及安全事务基础设施；
- 生产 UI 编辑路径已接入统一执行控制与文件安全事务；
- Agent 工具执行链已通过库级集成验证，生产 UI 接线尚未完成。

## 4. 契约与数据

| 项 | 内容 |
|---|---|
| 迁移 42 | Wait/Process identity/控制表 |
| 迁移 43 | Execution Claim |
| 迁移 44 | Kill 开始/完成时间 |
| 迁移 45 | Approval control_generation |
| 迁移 46 | Session cleanup tasks + document_sessions.run_id |
| 迁移 47 | Boot recovery 状态 |
| 错误码 | `PROJECT_EXECUTION_BLOCKED`、`STALE_EXECUTION_GENERATION`、`PROJECT_BOOT_RECOVERY_FAILED`、`PROJECT_BOOT_RECOVERY_CONFLICT` |
| Token | 新增路径不持久化明文 token |
| C3.1 | 协议未修改 |

## 5. 测试映射

```text
npm test          602/602
npm run test:docs  21/21
npm run arch:lint  PASS
```

| 范围 | 证据 |
|---|---|
| B1 | `document-b1-integration`、`tool-loop`、`document-tool-catalog` |
| B2 Wait | `agent-run-wait` 12/12 |
| B2 Approval | `agent-run-approval` 5/5 |
| B2 Resume | `agent-run-resume` 7/7 |
| B2 Claim | `agent-run-execution` 8/8 |
| B2 崩溃 | `b2-crash-e16` 9/9，真实子进程 SIGKILL |
| B3 Apply | `b3-apply` 2/2 |
| B3 Verify | `b3-verify` 10/10 |
| B3 Save | `b3-save` 9/9 |
| B4.1 | `b4-execution-control` 10/10 |
| B4.2 | `b4-execution-gates` 9/9 |
| B4.3 | `b4-session-lifecycle` 16/16 |
| B4.4 | `b4-startup-recovery` 12/12 |
| 生产集成 | `edit-service` API 串联、`M5.3-B-INT-01`、B4.4-10 Kill 后手动保存拒绝 |
| 文档 | `docs` 21/21 |
| 架构 | `arch:lint` PASS |

全量测试包含 C1、C2、C3.1、M0～M5 既有回归。

## 6. 明确未完成

- B2/B3 Agent 工具链生产 UI 接线。
- 用户级 Wait/Run 主动取消 API。
- UI Kill 面板。
- 真实 Provider 验证。
- 发布级 Token 日志审计。
- C4 多文件与组审批。
- C3.1 文件事务 Recovery 本体重写。

## 7. 冻结条件

本次冻结满足：

1. B1～B4.4 阶段验收完成；
2. 生产旁路 INT-F01～F03 已修复并有测试；
3. INT-F04 已作为正式架构边界记录；
4. 测试映射与冻结提交可追溯；
5. 不启动 C4，不把未完成能力写成已上线。

## 8. 后续

- M5.3-B 冻结后，另行规划 Agent 工具链生产接线阶段；
- 该阶段必须单独设计评审，验证生产组合根、真实 Wait/Resume/Claim、B3 Handler/ResultVerifier、双重授权、Kill/Boot/Session 集成；
- C4 暂不启动。
