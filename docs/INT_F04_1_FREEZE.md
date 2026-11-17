# INT-F04.1 — 阶段验收签字与冻结

> 日期：2026-11-17
> 状态：**PASS — INT-F04.1 阶段验收通过并冻结**
> 实施提交：`47fd996`
> 设计基线：INT-F04 v2.1（`dd75eb4`）
> 冻结文档：`docs/INT_F04_FREEZE.md`

## 1. 签字结论

INT-F04.1（Agent Apply/Verify 生产工具链）通过阶段验收。

| 验收项 | 结论 |
|---|---|
| 迁移 48 | 通过，冻结；迁移 42～47 未修改 |
| ProjectExecutionServicesRegistry | 通过，项目级服务集冻结 |
| Run / Operation / request_id 幂等 | 通过 |
| in_progress reconciliation | 通过 |
| B2 → B3 → ResultVerifier 生产路径 | 通过 |
| Agent Session 实际清理 | 通过 |
| 客户端断开后后台继续与重连查询 | 通过 |
| 真实 SIGKILL 三窗口恢复 | 通过 |
| 身份与项目隔离 | 通过 |
| 正常关闭状态映射 | 通过 |
| Save | 仍禁用 |
| 生产 UI | 未接入 |

测试基线：

```text
test:int-f04-1   12/12
npm test         614/614
test:docs        21/21
arch:lint        PASS
```

## 2. 冻结内容

- `agent_tool_runs` / `agent_tool_operations` 职责分离。
- Run 是查询投影；B2 Claim、B3 执行、C3.1 事务证据是权威。
- Operation 是唯一持久化幂等记录。
- `in_progress` 不是执行成功证明；启动 reconciliation 不重签 Approval、不重 Claim、不重跑 Handler。
- `unknown` / `recovery_required` 不得改写为 failed/canceled。
- 正常关闭：未 Claim 且无执行证据 → canceled；已 Claim → unknown；已有 recovery_required 保持。
- 生产 HTTP 只允许 Apply/Verify；Save 工具未启用。
- 不修改 B1～B4.4、C3.1；不修改迁移 42～47。

## 3. 明确不宣称

- Agent Save 闭环未完成。
- 生产 UI Agent 编辑链未上线。
- INT-F04 整体未完成。
- Kill Switch 整体产品能力未完成。

## 4. 后续授权

- 授权启动 INT-F04.2：独立 Save Wait/Approval、Save Resume/Claim、B3 Save Handler、C3.1 `saveWithApproval`、ResultVerifier、关联与恢复证据。
- INT-F04.2 单独报告与验收；未通过前不启动 INT-F04.3。
- C4 未启动。
