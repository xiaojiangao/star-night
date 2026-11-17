# INT-F04.3 — 生产 UI Agent 编辑入口实施报告（待阶段验收）

> 日期：2026-11-17
> 状态：**PASS — INT-F04.3 阶段验收通过并冻结（见 `INT_F04_3_FREEZE.md`）；INT-F04 核心阶段完成。**
> 设计基线：INT-F04 v2.1（`dd75eb4`）
> 前置：INT-F04.1、INT-F04.2 PASS
> 范围：生产 UI 接入 Agent Apply / Verify / Save；保留宿主直连路径

## 1. 交付内容

| 项 | 内容 |
|---|---|
| UI 入口 | AI 侧栏新增“Agent 编辑”，与“修改”直连路径并列 |
| Agent 面板 | 指令、Run 状态、Wait 审批、Proposal Diff、事务、Version/Receipt |
| Apply | 用户按操作接受/拒绝；批准 Apply；显示工作副本事务 |
| Verify | 启动独立 Agent Verify Run；查询事务 `verified` |
| Save | 启动独立 Agent Save Run；独立 Save Approval；显示 Version/Receipt |
| 状态恢复 | RunId/stage 存 localStorage；刷新后从服务端恢复 Run/Wait |
| 轮询 | 每秒 GET `/api/agent-tools/run`，不依赖前端内存执行 |
| 证据 | Proposal、Transaction、Run/Wait、Version、Receipt 可追溯 |
| 直连路径 | `EditReviewPanel` 与 `/api/documents/*` 保留 |
| 测试 | INT-F04.3 4/4（2 静态 + 2 浏览器） |

## 2. UI 使用流程

```text
打开可编辑文件 → 编辑 → Agent 编辑
  → 输入修改要求 → 启动 Agent 编辑
  → Agent 生成 Proposal → UI 展示 Diff
  → 用户批准 Apply
  → 工作副本 applied
  → 启动 Agent 验证
  → verified
  → 启动 Agent 保存
  → 批准独立 Save
  → Version + Receipt
```

Apply 与 Save 是两个独立按钮与独立审批，不会一次授权完成两次操作。

## 3. 状态恢复

- `startnight.agentEdit:<root>:<file>:run` 保存当前 Run。
- `startnight.agentEdit:<root>:<file>:stage` 保存 apply/verify/save。
- 刷新/重新进入后 GET Run/Wait，恢复等待审批或继续验证/保存。
- 客户端不保存 Approval token。
- Run 完成后不会仅凭前端状态宣称成功；事务状态从服务端查询。

## 4. 浏览器证据

`tests/int-f04-3-ui.test.mjs` 使用真实浏览器 + 真实 HTTP 服务：

1. 打开项目与 `src/A.java`，进入编辑。
2. 点击“Agent 编辑”，确认直连“修改”路径仍存在。
3. 启动 Agent Apply Run。
4. UI 展示 Proposal，点击“批准 Apply”。
5. 点击“启动 Agent 验证”。
6. 点击“启动 Agent 保存”。
7. 点击“批准 Save”。
8. UI 显示“保存完成”；目标文件更新为修改后内容。
9. 在 Apply Wait 前刷新浏览器：重新进入后恢复同一 Run/Wait，`agent_tool_runs` 数量仍为 1，没有创建第二个 Run。
10. 拒绝 Apply：Wait denied，不创建 EditTransaction，不写文件。
11. 拒绝 Save：Wait denied，事务保持 verified，不创建 Receipt/Save ToolCall，不写文件。

测试使用 MockToolProvider 注入工具调用，验证 UI 与生产 HTTP 接线；真实 Provider 工具调用不在本阶段门禁。

双路径隔离：
- 浏览器测试确认“Agent 编辑”与“修改”入口同时存在。
- HTTP 测试 `INT-F04.1：直连 Approval 与 Agent Wait Approval 不混用` 证明两条路径 Approval ID 分离、Wait Approval 不使用直连 Approval。
- `INT-F04.2：Apply Approval 驱动 Save` 与 B3-S02 证明 Approval kind 不能跨用途。

## 5. 测试

```text
npm run test:int-f04-3   4/4
npm test                 622/622
npm run test:docs        21/21
npm run arch:lint        PASS
npm run build:renderer   PASS
```

## 6. UI 专项核对

| 专项 | 测试 | 结论 |
|---|---|---|
| 刷新/重新进入 | `INT-F04.3：生产 UI 完成 Agent Apply → Verify → Save`（刷新段落） | 同一 Run/Wait 恢复；无第二个 Run |
| 拒绝 Apply | `INT-F04.3：UI 拒绝 Apply 后停止执行` | Wait denied；无事务/无文件写入 |
| 拒绝 Save | `INT-F04.2：拒绝 Save 后文件/Version/Receipt/Handler 均不变` | 事务 verified；无 Receipt/ToolCall；文件不变 |
| 双路径隔离 | UI 入口同时存在 + HTTP Approval ID/kind 测试 | Agent 与直连 Approval 不混用 |

## 7. 未完成 / 边界

- 真实 Provider 的 Agent 工具调用未验证；当前浏览器 E2E 使用 MockToolProvider。
- 未提供产品化审批详情页的完整视觉打磨。
- 不修改 INT-F04.1/.2 冻结契约。
- 不修改 B1～B4.4、C3.1。
- 不启动 C4。
- 不能宣称真实模型驱动、Office/PDF/图片编辑或多文件 Agent 编辑已完成。

## 8. 建议

- 若接受浏览器 E2E + MockToolProvider 证据边界，可签署 INT-F04.3 PASS。
- 真实 Provider 工具调用应作为发布门禁单独验证，不纳入本次阶段冻结。
