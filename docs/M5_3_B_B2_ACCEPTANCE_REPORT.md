# M5.3-B B2 端到端安全验收报告

> 日期：2026-11-17
> 状态：**B2 端到端安全验收已执行；建议通过，待正式签字。**
> 边界：B2 未实现 Apply/Verify/Save Handler；本报告不宣称真实文件事务 E2E，也不宣称 M5.3-B 完成。
> 设计基线：`docs/M5_3_B_WRITE_HANDLERS_DESIGN.md` v3（已冻结）。
> 补充（2026-11-17）：E16 真实进程中断/重启验证已完成，见 `docs/M5_3_B_B2_E16_REPORT.md`；E15 的恢复证据缺口已补齐，B2 可进入正式签字。

## 1. 测试环境

```text
Windows 11 Pro 10.0.26200
Node v24.14.0
npm 10.2.1
NTFS 本地卷
临时项目 + 真实 SQLite 文件
MockToolProvider（仅用于驱动工具调用，不替代 Runtime/DB/文件系统断言）
```

## 2. 验收范围与边界

B2 验收覆盖：

- Wait 持久化与 AgentRun 状态；
- 宿主 Approval 签发与 Wait 绑定；
- ApprovalGrant 七元组与业务绑定；
- Resume 一次性恢复权；
- 执行 Claim 与崩溃窗口分类；
- Agent Loop 暂停/恢复/拒绝/执行资格集成。

明确不在本阶段：

- Apply/Verify/Save Handler；
- 真实 C3.1 文件事务 E2E（本报告中的 Intent/Receipt 为受控夹具）；
- Kill Switch、Session 全生命周期；
- 真实 Provider。

## 3. 验证结果

```text
npm run test:b2-acceptance      6/6
npm run test:agent-wait        12/12
npm run test:agent-approval     5/5
npm run test:agent-grant        8/8
npm run test:agent-resume       7/7
npm run test:agent-execution    8/8
npm run test:loop-resume        5/5
npm test                      525/525
npm run test:docs              21/21
npm run arch:lint              PASS
```

## 4. 验收矩阵 E01–E15

| 编号 | 场景 | 证据/测试 | 实际结果 |
|---|---|---|---|
| E01 | Apply 正常审批 | `b2-acceptance` B2-E01；`agent-loop-resume` B2.2.5-01 | 暂停 → 审批 → Resume → Claim → `ready_to_execute`；Handler 0 次；用户文件字节不变；无 `edit_transactions` |
| E02 | Save 正常审批 | `agent-loop-resume` B2.2.5-05 | 独立 Save Approval → Resume → Claim → `ready_to_execute`；Apply 授权未复用；Handler 0 次 |
| E03 | 用户拒绝 | `agent-loop-resume` B2.2.5-02；`agent-run-resume` B2.2.3-05 | `APPROVAL_DENIED`；原写调用不执行；无执行记录 |
| E04 | Approval 过期 | `agent-run-grant` B2.2.2-07；`agent-run-resume` B2.2.3-06 | 过期 token 由 `assertUsable` 拒绝；过期 Wait 由 Resume 拒绝；无执行 |
| E05 | 并发 Resume | `agent-run-resume` B2.2.3-07（两个子进程） | 一个成功，一个 `RESUME_ALREADY_RESOLVED`；Approval 仍未被消费 |
| E06 | 重复 Resume | `agent-run-resume` B2.2.3-02 | 后续请求 `RESUME_ALREADY_RESOLVED`；Wait 保持 approved；Run 保持 running |
| E07 | Approval 已消费、无 Intent | `agent-run-execution` B2.2.4-02；`agent-loop-resume` B2.2.5-04；`b2-acceptance` E15 | `unknown` / `APPROVAL_CONSUMED_NO_INTENT`；不调用 Handler；不重试 |
| E08 | 已有 Intent | `agent-run-execution` B2.2.4-03；`agent-loop-resume` B2.2.5-03；`b2-acceptance` E15 | `recovery_required`；推荐 `recoverApply`/`recoverFile`；不调用 Handler |
| E09 | 已有完成证据 | `agent-run-execution` B2.2.4-04/05；`b2-acceptance` E15 | Apply 事务 applied/verified/saved → `already_settled`；Save saved + Receipt → `already_settled`；Save saved 无 Receipt → `recovery_required` |
| E10 | 重复 Claim | `agent-run-execution` B2.2.4-01；`b2-acceptance` E15 | 同一 Run+callId 只有一条执行记录；重复准备返回 `in_progress` |
| E11 | 同 callId 不同参数 | `agent-run-execution` B2.2.4-01 | `CALL_ID_REUSE_WRITE`；不执行 |
| E12 | 旧进程恢复 | `agent-run-execution` B2.2.4-07；`agent-run-resume` B2.2.3-03 | 旧 `process_instance_id` 被拒绝；执行记录进入 unknown，不执行 |
| E13 | Token 泄漏 | `b2-acceptance` B2-E13 | Wait/Checkpoint/Ticket/ToolResult/DB/审计/tool_calls/控制台/错误栈均未出现明文 token |
| E14 | Approval/Grant 错配 | `agent-run-grant` B2.2.2-02/03/04/05；`agent-run-resume` B2.2.3-04 | 七元组任一错配、跨 Wait/Approval、Apply↔Save、token 错误全部拒绝 |
| E15 | 崩溃/重启分流 | `b2-acceptance` E15（新进程读取） | Wait/Approval/Resume/Claim/Consumed/Intent/完成证据均由新进程分类，未盲目调用 Handler |

## 5. E15：新进程读取的持久化节点

`tests/b2-acceptance.test.mjs` 通过独立子进程 `tests/helpers/b2-state-child.mjs` 打开同一 SQLite 文件并读取/判定状态；测试进程与子进程不共享内存。

| 节点 | 新进程观察 |
|---|---|
| Wait 创建后 | Wait `pending`、Run `waiting_approval`、Approval 未使用、执行记录 0 |
| Approval 签发后 | Wait `pending` 且 `approval_id` 已绑定、Approval 未使用 |
| Resume 后 | `prepareExecution` → `execute` / `claimed` |
| 执行 Claim 后 | 新进程再次准备 → `in_progress`；执行记录仍为 1 |
| Approval 消费后、无 Intent | `unknown` / `APPROVAL_CONSUMED_NO_INTENT`；不执行 |
| Intent 已建立 | `recovery_required`；不执行 |
| 完成证据 | `already_settled`；不重复执行 |

## 6. E13：Token 泄漏检查面

检查对象：

- `agent_run_waits`（含 `conversation_json`/`counters_json`/所有列）；
- `agent_runs`；
- `agent_run_executions`；
- `execution_approvals`（只允许 token hash，不允许明文）；
- `audit_log`；
- `tool_calls`；
- Resume Ticket；
- Checkpoint；
- ToolResult / 集成结果；
- 错误对象 message/stack；
- 控制台输出（测试期间捕获）。

结果：均未出现明文 token。

限制：B2 路径没有独立应用 logger；本报告用控制台捕获 + DB 全表扫描证明当前路径不输出 token，但不等价于发布级日志审计。

## 7. 诚实边界

1. **没有 Apply/Verify/Save Handler。** 本报告的 Handler 调用次数均为 0；`ready_to_execute` 只代表执行资格，不代表文件事务开始或成功。
2. **C3.1 Intent/Receipt 是受控夹具。** E08/E09 与 E15 的 Intent/Receipt 通过测试直接写入事务/Receipt 表，用于验证分类和“不重调 Handler”，不是真实文件事务 E2E。
3. **重启会触发现有启动恢复。** `openProject()` 会把 `running` 的 `agent_runs` 标为 failed，并把 `executing` tool_calls 标为 unknown。这是既有行为；B2 验收以 Wait/Execution 持久化证据为准。持久化 Run 生命周期终结属于 B4/后续治理。
4. **真实 Provider 未验证。** 工具循环由 MockToolProvider 驱动；Runtime、DB、文件系统断言是真实的。
5. **Token 日志审计有限。** 当前路径无独立 logger；发布前仍需专门日志扫描与异常路径审计。

## 8. 结论

- E01–E15 均有可复现测试证据。
- 没有发现 B2 范围内需要返工的安全缺陷。
- B2 仍未实现文件写入；B3/B4 未启动。
- 建议：**B2 端到端安全验收通过并冻结**，随后再启动 B3 Apply/Verify/Save；在 B3 完成前，不得宣称 M5.3-B 写工具链交付。

## 9. 一句话

**B2 已经证明：Agent 可以在授权、恢复、崩溃与不确定状态下不越权、不重复执行；但它还没有真正写过一个用户文件。**
