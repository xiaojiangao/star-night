# INT-F04.3 — 阶段验收签字与冻结

> 日期：2026-11-17
> 状态：**PASS — INT-F04.3 阶段验收通过并冻结**
> 实施提交：`f623175`（UI 专项补测）
> 前置：INT-F04.1、INT-F04.2 PASS

## 1. 签字结论

INT-F04.3（生产 UI Agent 编辑入口）通过阶段验收。

| 验收项 | 结论 |
|---|---|
| Agent 编辑入口 | 通过 |
| 原宿主直连修改路径保留 | 通过 |
| Proposal Diff 与逐项接受/拒绝 | 通过 |
| 独立 Apply 授权 | 通过 |
| Agent Verify | 通过 |
| 独立 Save 授权 | 通过 |
| Run / Wait 查询与轮询 | 通过 |
| 刷新后 Run/Wait 恢复 | 通过；Run 数量不增加 |
| 拒绝 Apply | 通过；无 Transaction/文件写入 |
| 拒绝 Save | 通过；事务 verified、无 Receipt/ToolCall |
| Agent / 直连路径隔离 | 通过 |
| 真实浏览器 + 真实 HTTP 端到端 | 通过 |
| Version / Receipt / 执行证据展示 | 通过 |

测试基线：

```text
test:int-f04-3   4/4
test:int-f04-2   4/4
npm test         622/622
test:docs        21/21
arch:lint        PASS
build:renderer   PASS
```

## 2. 冻结边界

- Agent 编辑与直连修改入口并存。
- Apply 与 Save 是两次独立用户授权。
- UI 只保存 RunId/stage 恢复线索；真实执行状态从服务端查询。
- UI 不接触 Approval Token。
- 不新增第二套 Agent 执行、审批或文件写入路径。
- 不修改 INT-F04.1/.2、B1～B4.4、C3.1。

## 3. 明确未完成

- 真实 Provider 的模型理解与工具调用稳定性。
- Office / PDF / 图片编辑。
- 多文件 Agent 编辑。
- C4。

这些不影响 INT-F04.3 验收，但属于后续独立门禁。
