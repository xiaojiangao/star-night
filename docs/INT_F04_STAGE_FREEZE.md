# INT-F04 — 核心阶段整体验收与冻结

> 日期：2026-11-17
> 状态：**PASS — INT-F04 核心阶段完成并冻结**
> 范围：设计 v2.1、INT-F04.1、INT-F04.2、INT-F04.3
> 前置：M5.3-B 已冻结（`0d4b19e`、tag `m5.3-b-frozen`）

## 1. 总体验收结论

INT-F04 核心阶段完成：

| 阶段 | 结果 |
|---|---|
| INT-F04 设计 v2.1 | PASS / 冻结 |
| INT-F04.1 Apply / Verify | PASS / 冻结 |
| INT-F04.2 Save | PASS / 冻结 |
| INT-F04.3 生产 UI | PASS / 冻结 |

最终测试基线：

```text
npm test          622/622
test:int-f04-3     4/4
test:int-f04-2     4/4
test:docs         21/21
arch:lint         PASS
build:renderer    PASS
```

## 2. 已完成能力

```text
用户提出修改需求
  → Agent 分析 / Proposal
  → UI Proposal Diff / 逐项接受或拒绝
  → 独立 Apply 授权
  → Wait → Approval → Claim → B3 Apply
  → Agent Verify
  → 独立 Save 授权
  → Wait → Approval → Claim → B3 Save
  → C3.1 saveWithApproval
  → ResultVerifier → Version / Receipt
```

具备：

- 生产 HTTP Agent 工具链；
- 生产 UI Agent 编辑入口；
- 异步 Run/Wait 生命周期；
- 刷新后服务端状态恢复；
- Apply / Save 独立授权；
- 拒绝、失败、Kill、SIGKILL 恢复语义；
- 原宿主直连编辑路径保留；
- 不暴露 Approval Token。

## 3. 冻结边界

- INT-F04.1 / .2 / .3 契约冻结。
- B1～B4.4、C3.1 冻结不变。
- 迁移 42～49 保持各阶段状态。
- 不新增第二套 Agent 执行、审批或文件写入路径。
- 不把真实 Provider、Office/PDF/图片、多文件 Agent、C4 混入本阶段完成声明。

## 4. 明确未完成

- 真实 Provider 的模型理解与工具调用稳定性。
- 发布安全门禁：Token、日志、凭证、权限、更新、安装。
- Office / PDF / 图片编辑。
- 多文件 Agent 编辑。
- C4 多文件与组审批。

## 5. 产品状态声明

**可以声明：**

StartNight 已具备生产 UI 下的 Agent 单文件编辑闭环，包括 Proposal Review、独立 Apply / Verify / Save、审批、执行、持久化与结果验证。

**不能声明：**

- 真实 Provider 已通过验证；
- Office / PDF / 图片编辑已完成；
- 多文件 Agent 编辑已完成；
- C4 已启动或完成。

## 6. 后续方向

优先建议启动“真实 Provider 集成与发布安全门禁”设计，不与 C4 捆绑。

C4、Office/PDF/图片、多文件 Agent 分别独立评审。
