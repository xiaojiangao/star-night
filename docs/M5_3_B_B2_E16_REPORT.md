# M5.3-B B2 — E16 真实进程中断与重启验证

> 日期：2026-11-17
> 环境：Windows 11 Pro 10.0.26200 · Node 22.19.0 · NTFS
> 范围：补齐 E15 缺少的“原进程被强制终止 + 新进程接管恢复”证据。**不实现 B3，不改 C3.1 协议。**

## 1. 结论

E16-01～E16-07 全部通过：

- 阶段操作在独立子进程中完成，随后 `SIGKILL`；
- 测试进程通过正式入口 `openProject()` 重开项目（触发 `recoverInterruptedState`）；
- 分类由新的子进程调用 `AgentRunExecutionService.prepareExecution()` 完成；
- 所有阶段 Handler 调用次数为 0；
- 没有出现重复 Claim、重复执行或自动恢复旧任务。

E15 的“持久化 + 跨进程分类”由 E16 补成“真实进程中断 + 重启接管”。

## 2. 方法

```text
子进程 A：打开真实项目 → 执行阶段 → 输出持久化 ID → SIGKILL
测试进程：不共享内存，重新 openProject()（启动恢复）
子进程 B：打开同一项目 → prepareExecution / 读取状态 → 输出结果
```

- 不使用正常关闭流程；
- 不依赖测试进程内存中的 Wait/Approval；
- 每次断言都读取真实 SQLite 与 `agent_runs` / `agent_run_waits` / `agent_run_executions`。

## 3. 验收矩阵

| ID | 崩溃点 | 重启后状态 | 结果 |
|---|---|---|---|
| E16-01 | Wait 创建并提交后 | Wait `pending`；Run `waiting_approval`；Execution 0 | 通过：不误恢复旧任务 |
| E16-02 | Approval 签发并绑定后 | Wait `pending`；Approval 已绑定；`used_at = NULL`；`prepareExecution → not_resumed` | 通过：不能自行执行 |
| E16-03 | Resume 完成后 | Wait `approved`；Run `failed`（启动恢复）；再次 Resume → `RESUME_ALREADY_RESOLVED`；Execution 0 | 通过：不能重复恢复 |
| E16-04 | Execution Claim 完成后 | Execution 1 条；再次 `prepareExecution → in_progress`；不新增记录 | 通过：不能重复 Claim |
| E16-05 | Approval 已消费、无 Intent | `prepareExecution → unknown`；Execution `unknown` | 通过：不重调 Handler |
| E16-06 | Intent（`preparing`）已存在 | `prepareExecution → recovery_required` | 通过：不自动执行 |
| E16-07 | 完成证据（saved + Receipt）已持久化 | `prepareExecution → already_settled`；Execution `settled` | 通过：不重复结算 |

补充：

- E16-01～04 的阶段由子进程真实执行；E16-05～07 使用受控 Intent/Receipt 夹具（与 E07–E09 一致），不声称真实文件事务 E2E。
- 所有阶段子进程的 Handler 调用计数为 0。
- E16-03 的第二次 Resume 使用阶段子进程通过标准输出返回的 token（仅内存传递，不落库/日志）。

## 4. 观察到的启动行为

`openProject()` 的 `recoverInterruptedState` 会把遗留 `running` 的 Agent Run 标为 `failed`。E16-03 的 Run 在 Resume 后处于 `running`，重启后被标为 `failed`；这不会自动继续执行，也不会产生新的 Execution。

Wait 为 `pending` / `approved` 时不被启动恢复改写；分类仍由 Wait/Run/Execution/Approval 证据决定。

## 5. 测试

```text
npm run test:b2-crash   7/7
npm test                532/532
npm run test:docs       21/21
arch:lint               PASS
```

## 6. 已知限制

1. Provider 仍是 `MockToolProvider`；Runtime/DB/文件系统是真实的。
2. B2 没有 Apply/Verify/Save Handler；E16-05～07 的 Intent/Receipt 是受控夹具。
3. 启动恢复把 `running` Run 标为 failed 是既有行为；Run 生命周期治理属于 B4。
4. Token 日志审计仍是发布门禁，E16 不扩大该范围。
5. E16-03 的第二次 Resume 使用内存中 token；没有把 token 写入持久化或日志。

## 7. 建议

E16 补上了 E15 缺少的真实崩溃恢复证据。建议：

1. 正式签署 B2 端到端安全验收。
2. 单独提交 B2 冻结状态文档。
3. 再进入 B3（Apply/Verify/Save + ResultVerifier），不提前实现 B4。
