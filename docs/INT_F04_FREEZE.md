# INT-F04 — 设计门禁签字与冻结

> 日期：2026-11-17
> 状态：**PASS — 设计冻结，允许按阶段实施**
> 设计版本：INT-F04 v2.1
> 设计提交：`dd75eb4`
> 前置：M5.3-B 已冻结（`0d4b19e`、tag `m5.3-b-frozen`）

## 1. 签字结论

INT-F04 设计评审通过并冻结。

| 评审项 | 结论 |
|---|---|
| D1 项目级服务集与隔离 | 通过 |
| D2 异步 Run/Wait 查询 | 通过 |
| 客户端幂等键与唯一性 | 通过 |
| approve/deny 进行中与并发 | 通过 |
| in_progress 崩溃 reconciliation | 通过 |
| D3 故障窗口 | 通过 |
| D4 Controller/Handler 职责 | 通过 |
| D5 Kill/Boot/Session 复用 | 通过 |
| D6 独立 Save 授权 | 通过 |
| execution/cleanup 分离 | 通过 |
| INT-F04-01～27 | 冻结 |

## 2. 冻结边界

- 迁移 48 只新增 `agent_tool_runs`、`agent_tool_operations` 投影/幂等结构。
- 不修改迁移 42～47。
- 不修改 B1～B4.4 状态机、迁移与语义。
- 不复制/重写 C3.1 事务、备份、替换、恢复。
- 不创建第二套 Approval/ExecutionControl/SessionLifecycle。
- `agent_tool_runs` 是查询投影，不是第二套执行事实账本。
- `agent_tool_operations` 是唯一幂等记录，不使用 `write_requests` 双账本。
- Handler 结果只能从持久化证据与 ResultVerifier 恢复；响应丢失不重跑。

## 3. 阶段授权

| 阶段 | 状态 |
|---|---|
| INT-F04.1 | 已授权启动 |
| INT-F04.2 | 等待 INT-F04.1 PASS |
| INT-F04.3 | 等待 INT-F04.2 PASS |
| C4 | 未启动 |

每阶段独立报告、测试与验收；前一阶段未通过不进入下一阶段。

## 4. 一句话

**INT-F04 冻结的是“生产 Agent 工具执行链如何接入既有 B2/B3/C3.1 与 Kill/Session”；它不是 UI 已完成或生产 Agent 编辑已上线。**

## 5. 实施完成记录

- INT-F04.1 PASS · 冻结：`docs/INT_F04_1_FREEZE.md`
- INT-F04.2 PASS · 冻结：`docs/INT_F04_2_FREEZE.md`
- INT-F04.3 PASS · 冻结：`docs/INT_F04_3_FREEZE.md`
- 核心阶段整体：`docs/INT_F04_STAGE_FREEZE.md`

设计冻结不等于代码完成；上述阶段文档记录实际实施与验收证据。
