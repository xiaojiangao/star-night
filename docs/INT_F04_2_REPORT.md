# INT-F04.2 — Agent Save 工具链实施报告（待阶段验收）

> 日期：2026-11-17
> 状态：**PASS — INT-F04.2 阶段验收通过并冻结（见 `INT_F04_2_FREEZE.md`）；INT-F04.3 未启动。**
> 设计基线：INT-F04 v2.1（`dd75eb4`）
> 阶段前置：INT-F04.1 PASS（`docs/INT_F04_1_FREEZE.md`）
> 范围：独立 Save Wait/Approval、Save Resume/Claim、B3 Save Handler、C3.1 `saveWithApproval`、ResultVerifier、关联与幂等

## 1. 交付内容

| 项 | 内容 |
|---|---|
| 迁移 49 | `agent_tool_runs.origin_run_id / proposal_id / transaction_id` 关联字段；不改 42～48 |
| Save 启用 | 生产服务集 `enableSaveTool=true`；Apply/Verify/Save 均暴露 |
| 独立 Save Wait | Agent 工具调用 `document.save` 进入审批等待 |
| 独立 Save Approval | `AgentRunApprovalService.issueSave`；不复用 Apply token |
| Resume/Claim | 复用 B2 状态机 |
| B3 Save Handler | `document.save` → `saveWithApproval` |
| ResultVerifier | 独立核验 Version/Receipt/文件 Hash/文件身份 |
| 关联 | Run 返回 originRunId / proposalId / transactionId |
| 测试 | INT-F04.2 4/4 |

## 2. Save 执行路径

```text
已有 Apply + Verify 结果
  → 新 Agent Run（document.save）
  → Save Wait
  → 独立 Save Approval
  → Resume
  → Execution Claim
  → B3 Save Handler
  → C3.1 saveWithApproval
  → ResultVerifier
  → settle
```

Save 不调用新的文件写入实现；`AgentToolService` 仍不直接调用 `saveWithApproval`。

## 3. 测试证据

```text
npm run test:int-f04-2   4/4
npm test                 622/622
npm run test:docs        21/21
npm run arch:lint        PASS
```

| 验收项 | 证据 |
|---|---|
| INT-F04-12 | 真实 Save Wait → 独立 Approval → Handler → Version/Receipt；目标文件更新 |
| INT-F04.2-SIGKILL | 生产 HTTP Save → Save Intent（`saving`）后真实 SIGKILL；重启后 Run/Operation/Claim=`recovery_required`，`TRANSACTION_SAVING`；无新 Approval/Claim/Handler；Version/Receipt 不增加 |
| Verify 前置 | 未验证事务 Approve 返回 `TRANSACTION_NOT_VERIFIED`；Wait 保持 pending、无 Approval、无 Claim、无 Save ToolCall、文件不变；验证后可重新审批成功 |
| Save 独立授权 | Wait approval kind=`save`，与 Apply Approval ID 不同 |
| 关联保留 | Run 返回 originRunId/proposalId/transactionId；transaction 关联 proposal |
| 幂等 | 重复 approve 返回既有结果，不第二次写入 |
| 拒绝 Save | Wait denied；事务保持 verified；无 Receipt、无 Save ToolCall、文件不变 |
| 错误审批 | 对 Save 传 acceptanceId → `AGENT_TOOL_SAVE_ACCEPTANCE_NOT_APPLICABLE` |
| ResultVerifier | Save 成功后 Version + Receipt 存在；独立 verifier 通过 |
| Apply Approval 驱动 Save | 复用 B3-S02（Approval kind 不能混用）；HTTP 层不接受 Apply token |

复用既有证据：

- INT-F04-22 ResultVerifier incomplete：B3-S08/S09。
- Save 崩溃恢复：INT-F04.2-SIGKILL 生产路径 + C2.3/C3.1 底层事务证据。
- C3.1 唯一写入路径：`saveWithApproval` 未修改。

## 4. 明确未完成

- INT-F04.3 生产 UI Agent 编辑入口未接入。
- 未提供产品化 Save 审批 UI。
- 未启动 C4。
- 不修改 B1～B4.4、C3.1；迁移 42～48 保持冻结。

## 5. 边界

当前只能宣称：

- Agent Apply / Verify / Save 工具链已接入生产 HTTP。
- Save 使用独立授权与既有 C3.1 写入路径。

仍不能宣称：

- 生产 UI Agent 编辑链已上线。
- INT-F04 整体完成。

## 6. 建议

建议阶段评审：

- Save 路径证据、Verify 前置断言与 HTTP 级 SIGKILL 均已补齐，建议签署 INT-F04.2 PASS，并授权 INT-F04.3。
- 仍需保持边界：生产 UI Agent 编辑链未上线，INT-F04 整体未完成。
