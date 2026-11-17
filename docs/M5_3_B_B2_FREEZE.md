# M5.3-B B2 — 验收签字与冻结

> 日期：2026-11-17
> 状态：**PASS — 正式验收通过并冻结**
> 验收基线：M5.3-B v3 冻结设计（`docs/M5_3_B_WRITE_HANDLERS_DESIGN.md`）
> 最终补充提交：`6775809`
> 分支：`m0a-runtime`

## 1. 签字结论

M5.3-B B2 端到端安全验收通过，允许冻结。

| 验收项 | 结论 |
|---|---|
| B2.1 Wait 持久化与状态机 | 通过 |
| B2.2.1 Approval 签发 | 通过 |
| B2.2.2 Grant 绑定校验 | 通过 |
| B2.2.3 Resume 一次性恢复权 | 通过 |
| B2.2.4 执行 Claim 与崩溃窗口分类 | 通过 |
| B2.2.5 Agent Loop 暂停与恢复集成 | 通过 |
| E01–E14 | 通过；E13 保留发布级日志审计 |
| E15 + E16 | 通过；E16 补足真实进程中断证据 |
| E16-01～09 | 通过，按冻结设计修正 |
| §6.5 启动生命周期契约 | 通过 |

## 2. 最终补充内容

提交 `6775809`：

- `AgentRunWaitService.expireStaleProcess({ processInstanceId })`：
  - 只处理旧 `process_instance_id` 的 `waiting_approval` Run/Wait；
  - Wait/Run 同一事务 `expired`；
  - Wait 非 pending 或进程身份不一致 → 审计并跳过；
  - 未使用 Approval 保留；
  - 清理失败 → `STALE_CLEANUP_FAILED`。
- `openProject(root, { processInstanceId, singleInstanceOwned })`：
  - 单实例所有权缺失 → `SINGLE_INSTANCE_REQUIRED`；
  - 清理失败 → `PROCESS_CLEANUP_FAILED`，启动失败关闭。
- `createProjectStore` / `startServer` / Electron 主进程传递进程实例。
- E16-01/02 按设计改为 `expired`；E16-04 用新进程身份，预期 `EXECUTION_PROCESS_MISMATCH`。
- E16-08 身份不一致跳过；E16-09 单实例门禁与失败关闭。

## 3. 证据

```text
test:b2-crash   9/9
npm test        534/534
test:docs       21/21
arch:lint       PASS
```

相关报告：

- `docs/M5_3_B_B2_ACCEPTANCE_REPORT.md`
- `docs/M5_3_B_B2_E16_REPORT.md`
- `docs/M5_3_B_WRITE_HANDLERS_DESIGN.md`（v3 冻结）

## 4. 本次签字不覆盖的事项

| 未完成 | 归属 |
|---|---|
| Apply / Verify / Save Handler | B3 |
| ResultVerifier | B3 |
| Kill Switch 完整实现 | B4 |
| Session 全生命周期治理 | B4 |
| 真实 C3.1 文件事务端到端验证 | 后续专项 |
| 真实 Provider 验证 | 后续集成 / 发布门禁 |
| 发布级 Token 日志审计 | 发布门禁 |
| Windows 以外文件系统 | 平台兼容性验证 |

**B2 通过不等于 M5.3-B 完成。**

## 5. 后续授权

- 允许启动 **B3**：Apply / Verify / Save + ResultVerifier。
- B3 不得修改 C3.1 冻结协议（迁移 37–41、身份/备份/替换/恢复）。
- B4 Kill Switch 与 Session 生命周期最后实施，不混入 B3。

## 6. 一句话

**B2 证明 Agent 在授权、恢复、崩溃与不确定状态下不会越权或重复执行；它还没有真正写用户文件。B3 才开始消费 C3.1 写链。**
