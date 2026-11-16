# M5 路线图、剩余阶段与依赖（2026-11-16）

> 用途：路线图审查材料。**不启动新阶段、不修改已冻结协议。**
> 来源：`docs/M5_AGENT_TOOL_RUNTIME_DESIGN.md`、`docs/ACCEPTANCE_TESTS.md` §2.20、C1–C3 各阶段报告。
> 说明：设计文档 §14 的“当前状态”停留在 C1，已被本文件取代；C3.1 收口见 `docs/M5_BATCH_C3_1_CLOSURE.md`。

## 1. 阶段状态

| 阶段 | 内容 | 状态 | 证据 |
|---|---|---|---|
| M5.1 | Tool Registry / Schema | ✅ 已实现 | Batch A；M5-01～04 |
| M5.2 | 只读 Tool Runtime | ✅ 已实现 | Batch B；六个只读工具；M5-06/12/14 |
| C1 | Review Acceptance + Execution Approval | ✅ 冻结 | 双授权、一次性消费、宿主身份 |
| C2.1 | 执行意图 Schema / Receipt 关联 | ✅ 冻结 | 迁移 35 |
| C2.2 | Apply Intent + Approval 原子关联 | ✅ 冻结 | `applyWithApproval`、SIGKILL 证据 |
| C2.3 | Save Intent / Receipt / Save 幂等 | ✅ 冻结 | 迁移 35；子进程故障用例 |
| C2.4 | API 审批收口 + Recovery Service | ✅ 冻结 | 强制 Approval；RecoveryService |
| C3.0 | 跨进程恢复互斥 / fencing | ✅ 冻结 | 48/48 源码核查；IC 压测保留 |
| C3.1.1–1.5 | 文件身份、备份、安全替换、文件恢复、Windows | ✅ 冻结 | 401/401；Windows + NTFS 边界 |
| **C4** | **多文件 Work Package** | ⛔ 设计门禁待 M5.3 完成 | 薄编排方向见 `docs/M5_ROADMAP_DECISION_20261116.md` §4 |
| **M5.3** | **Agent Tool Calling / 多轮循环** | ✅ M5.3-A 已验收冻结；✅ M5.3-B 设计冻结、B1 验收冻结；🟡 B2 端到端验收已执行，待签字；B3 未启动 | `docs/M5_3_A_TOOL_CALLING_REPORT.md`、`docs/M5_3_B_WRITE_HANDLERS_DESIGN.md`、`docs/M5_3_B_B1_REPORT.md`、`docs/M5_3_B_B2_ACCEPTANCE_REPORT.md`；决策见 `docs/M5_ROADMAP_DECISION_20261116.md` |
| **M5.4** | **安全与权限收口** | 🟡 部分完成 | C1–C3 覆盖大部分；L2/L3 执行门禁、跨 Agent taint 待补 |
| **M5.5** | **真实任务验证（Java 迁移）** | ⛔ 未开始 | 依赖 C4 + M5.3 |

## 2. 依赖关系

```text
M5.1 Registry
   ↓
M5.2 只读 Runtime
   ↓
C1 双授权
   ↓
C2 Apply/Save Intent（2.1 → 2.4）
   ↓
C3 文件安全链（3.0 → 3.1.5）
   ├──→ C4 多文件（需要独立设计）
   └──→ M5.3 Agent Tool Calling（需要 Provider 适配 + 循环）
              ↓
          M5.5 真实任务验证（同时依赖 C4）
```

约束：

- C4 不能直接复用 C3.1 的单文件事务模型；需要先回答多文件所有权、部分成功、隔离与恢复。
- M5.3 依赖工具运行时和写 Handler 的稳定接口；不应在 C4 未定时假设多文件工具可用。
- M5.5 必须等 C4 与 M5.3 都有稳定契约后再排期。
- M5.4 是横切收口，不是独立功能：随 C4/M5.3 的落地补门禁。

## 3. 剩余工作清单

### 3.1 C4 多文件（先设计，后实现）

必须先回答：

1. 所有权单位：Task / WorkPackage / 文件组？
2. 部分成功：A/C 成功、B 失败时，Version/Receipt/Task 状态如何表达？
3. 隔离：displaced/temp 目录如何在多文件间隔离与恢复？
4. 数据模型：扩展现有 `EditTransaction`，还是新增 WorkPackage/FileTransaction？
5. 授权：用户批准整组文件，还是逐文件？Approval 绑定范围是什么？
6. 恢复：如何表达“部分完成”，不伪造整体成功？

设计通过前不写 C4 代码。

### 3.2 M5.3 Agent Tool Calling

- Provider tool-call 适配：Anthropic / OpenAI-compatible / DeepSeek / Mock 的请求与响应归一化。
- 多轮循环：ToolResult 回填、步数/预算/无进展终止、`partial`。
- 工具调用与现有 `AgentRuntime` 的关系：不新增平行 Agent。
- Mock Provider 回归 + 真实模型最小循环。
- 与 Approval 的关系：模型不能自行批准；高风险工具仍需用户确认。

### 3.3 M5.4 安全与权限收口

- L3 零出站 / L2 逐次确认接入 Tool Runtime 执行门禁。
- 写 Handler 的 capability/scope 绑定（`document.apply_edit` / `document.save`）。
- collection ACL 深度测试。
- 跨 Agent / Memory 的 taint 保真与投毒防护。
- 审计与恢复的失败语义复核（含 auditDegraded 运维流程）。

### 3.4 M5.5 真实任务验证

- Java 迁移端到端：搜索 → 读取 → 提案 → 逐项接受 → Apply → Verify → 保存 → 报告。
- 有校验 profile 时 compile/test；无 profile 时明确标注未编译。
- 依赖 C4 的多文件 Partial 语义。

### 3.5 已知缺口（来自 M5 验收表）

| ID | 缺口 |
|---|---|
| M5-07 | `document.propose_edit` / `get_proposal` 工具 Handler 未接 |
| M5-13 | 多轮循环未实现 |
| M5-15 | unknown 三态区分（Confirmed/Unknown/Reconciled）未做 |
| M5-16 | 写审批后路径/身份重验已由 C3 覆盖，但需映射到 M5 验收 |
| M5-17 | L2/L3 执行门禁未接入 Runtime |
| M5-18 | 真实 Java 迁移未做 |
| M5-20 | 多文件未做 |
| M5-22 | 写 Handler 的业务证据核验待补 |
| M5-23/24 | 跨 Agent / Memory 的 taint 与来源未接 |

## 4. 已决定的下一步顺序

> 决定稿：`docs/M5_ROADMAP_DECISION_20261116.md`（2026-11-16 已批准）。**M5.3 先、C4 后；C4 采用薄编排。**

1. **M5.3-A**：Provider tool-call 适配 + 多轮循环 + 只读工具 + Mock 确定性测试。**✅ 已验收冻结**；真实 Provider 最小循环未验证。
2. **M5.3-B 设计已冻结；B1 已验收冻结；B2 端到端验收已执行，待签字**：设计稿 `docs/M5_3_B_WRITE_HANDLERS_DESIGN.md`（v3）。B1 报告 `docs/M5_3_B_B1_REPORT.md`；B2 验收报告 `docs/M5_3_B_B2_ACCEPTANCE_REPORT.md`。B3 Apply/Verify/Save 未启动；B4 未启动。
3. **C4 六问设计门禁**：用真实执行记录回答并冻结设计。
4. **C4 薄编排实现**：每文件独立事务，包级状态聚合；不新增 `work_packages` 表，不承诺跨重启。
5. **M5.5**：C4 设计完成后重新评估 Java 迁移顺序。
6. M5.4 随 M5.3/C4 落地补门禁。

M5.3 与 C4 不并行实施；C3.1 保持冻结。阶段顺序已决定，但仍**不按完成顺序自动推进**：C4 必须等 M5.3 完成并冻结设计后再启动。

## 5. 一句话

**先用 M5.3 证明 Agent 能在受控 ToolRuntime 上完成真实单文件工作，再用真实执行记录冻结 C4 的薄编排模型；C4 不新增跨文件事务，也不提前锁死工作包持久化。**
