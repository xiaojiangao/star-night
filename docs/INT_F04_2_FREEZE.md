# INT-F04.2 — 阶段验收签字与冻结

> 日期：2026-11-17
> 状态：**PASS — INT-F04.2 阶段验收通过并冻结**
> 实施提交：`54b3f02`
> 设计基线：INT-F04 v2.1（`dd75eb4`）
> 前置：INT-F04.1 PASS（`docs/INT_F04_1_FREEZE.md`）

## 1. 签字结论

INT-F04.2（Agent Save 生产工具链）通过阶段验收。

| 验收项 | 结论 |
|---|---|
| Save 独立 Wait / Approval | 通过 |
| Verify 前置条件 | 通过 |
| B3 Save Handler / C3.1 saveWithApproval | 通过 |
| ResultVerifier | 通过 |
| Run / Proposal / Transaction 关联 | 通过 |
| Save 幂等与重复审批保护 | 通过 |
| 生产 HTTP Save SIGKILL / 重启恢复 | 通过 |
| 迁移 49 | 通过并冻结 |
| 迁移 42～48 | 未修改 |
| B1～B4.4 / C3.1 | 未修改 |

测试基线：

```text
test:int-f04-2   3/3
npm test         617/617
test:docs        21/21
arch:lint        PASS
```

## 2. 冻结内容

- Save 独立授权，不复用 Apply Approval。
- Verify 未通过禁止 Save；失败时不创建 Approval/Claim/ToolCall，文件不变。
- Save Handler 复用 C3.1 `saveWithApproval`，无第二套文件写入。
- ResultVerifier 独立验证 Version、Receipt、Hash、文件身份。
- 原 Run / Proposal / Transaction 关联保留。
- 生产 HTTP Save Intent 后真实 SIGKILL：Run/Operation/Claim 进入 `recovery_required`，不重签/重 Claim/重跑 Handler，无第二 Version/Receipt。
- 迁移 49 仅增加关联字段；迁移 42～48 保持冻结。

## 3. 明确不宣称

- 生产 UI Agent 编辑链未上线。
- INT-F04 整体未完成。
- 未启动 C4。

## 4. 后续授权

- 授权启动 INT-F04.3：生产 UI Agent 编辑入口。
- INT-F04.3 完成后单独报告与验收。
- 不修改 INT-F04.1/.2 冻结契约，不接 C4。
