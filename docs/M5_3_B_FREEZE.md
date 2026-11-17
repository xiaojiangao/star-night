# M5.3-B — 正式整体验收签字与冻结

> 日期：2026-11-17
> 状态：**PASS — 方案 A 整体冻结**
> 基线提交：`84c062e`（B4.4）、`c7df54d`（生产旁路修复与集成审计）
> 冻结依据：`docs/M5_3_B_TOTAL_REPORT.md`、`docs/M5_3_B_INTEGRATION_REPORT.md`

## 1. 签字结论

M5.3-B 按方案 A 通过整体验收并冻结。

| 范围 | 结论 |
|---|---|
| B1 工具与 Proposal | PASS |
| B2 Wait/Approval/Resume/Claim | PASS |
| B3 Apply/Verify/Save | PASS |
| B4.1 执行控制 | PASS |
| B4.2 执行入口门禁 | PASS |
| B4.3 Session 生命周期 | PASS |
| B4.4 启动恢复/单实例/宿主路由 | PASS |
| 生产旁路修复 INT-F01～F03 | PASS |
| 架构边界 INT-F04 | 记录并冻结 |

测试基线：

```text
npm test          602/602
npm run test:docs  21/21
npm run arch:lint  PASS
```

## 2. 正式生产能力定义

**生产 UI 编辑路径：**

```text
Proposal → Review → Apply Approval → EditService.applyWithApproval
→ Verify → Save Approval → EditService.saveWithApproval → C3.1
```

共享 C1/C2/C3.1、Approval ledger、ExecutionControl、SessionLifecycle。

**Agent 工具执行路径：**

```text
AgentRuntime → Wait → Approval → Resume → Claim → B3 Handler → ResultVerifier
```

该链路已在库级组合根与测试中验证，但**尚未接入生产 UI**。

## 3. 冻结边界

- 不宣称 B3 生产 Agent 编辑链已上线。
- 不宣称生产 UI 经过 Wait/Resume/Claim。
- 不宣称生产 UI 经过 B3 Handler/ResultVerifier。
- 不宣称 M5.3-B 完成 Agent 工具链生产接线。
- 不宣称 Kill Switch 整体产品能力完整。

## 4. 未完成能力

- Agent 工具链生产 UI 接线。
- 用户级 Wait/Run 主动取消 API。
- UI Kill 面板。
- 真实 Provider。
- 发布级 Token 日志审计。
- C4 多文件与组审批。
- C3.1 Recovery 本体重写。

## 5. 后续约束

- Agent 工具链生产接线必须独立设计评审，不得借 M5.3-B 冻结顺手扩大范围。
- 该阶段必须验证生产组合根一致、真实 Wait/Resume/Claim、B3 Handler/ResultVerifier、授权不双绑/不重复消费、Kill/Boot/Session 全链路有效。
- C4 暂不启动。

## 6. 一句话

**M5.3-B 冻结的是“生产 UI 宿主直连编辑路径 + Agent 写执行后端契约”；它不是“Agent 工具链已接入生产 UI”的声明。**
