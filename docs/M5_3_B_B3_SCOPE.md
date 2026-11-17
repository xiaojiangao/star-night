# M5.3-B B3 — 实施边界与验收范围

> 日期：2026-11-17
> 前置：B2 已签字冻结（`docs/M5_3_B_B2_FREEZE.md`，最终提交 `6775809`）
> 设计基线：`docs/M5_3_B_WRITE_HANDLERS_DESIGN.md` v3（冻结）
> 本轮只核对 B3 边界，不启动 B4/C4。

## 1. B3 目标

把已冻结的 C3.1 单文件写链真正接入 Agent 工具调用：

```text
document.propose_edit
  → 用户逐项接受
  → document.apply_edit（Apply Approval + 工作副本）
  → document.verify_edit（独立验证）
  → document.save（独立 Save Approval + C3.1 安全替换）
  → ResultVerifier 业务证据
```

B3 结束后，Agent 可以真正写一个用户文件，但**每次写入仍由宿主授权**。

## 2. 范围内

| 内容 | 要求 |
|---|---|
| `document.apply_edit` Handler | 只调用 `applyWithApproval`；不直接写 target；Handler 独占 tool_call 审计 |
| `document.verify_edit` Handler | 调用 `edit.verify`；失败不得进入 save |
| `document.save` Handler | 调用 `saveWithApproval`；必须使用独立 Save Approval |
| Save Approval 签发 | 宿主为 save Wait 签发；不复用 Apply Approval |
| ResultVerifier | 校验 Version/Receipt/identity/backup 证据；业务证据失败 → failed，不是 succeeded |
| ToolRuntime 写模式集成 | 执行资格、审批、tool_call 生命周期与 B2 一致 |
| 端到端测试 | 真实临时 DB/文件系统，Mock Provider 驱动多轮；不 mock C3.1 链 |

## 3. 范围外

- B4 Kill Switch、Session 全生命周期、单实例以外的进程治理。
- C4 多文件、组审批、工作包持久化。
- 真实 Provider 验证、发布级 Token 日志审计。
- Windows 之外的文件系统矩阵。
- 修改 C3.1 冻结协议、迁移 37–41、身份/备份/替换/恢复语义。
- 让 Agent 自行批准、自动重试已消费 Approval、跳过 Verify 直接 Save。

## 4. 关键安全不变量

1. Apply 与 Save 是两次独立授权；Save 不能复用 Apply 的 token。
2. Handler 不直接写 target；只调用 EditService 的受保护方法。
3. `document.apply_edit` / `document.save` 的 tool_call 由 Handler 独占审计。
4. Verify 未通过不得 Save。
5. ResultVerifier 只接受可核验证据（Version、Receipt、身份、备份、文件 Hash）；Handler 自报成功不算。
6. 同一次恢复后的写调用最多执行一次；B2 的 claim/resume 语义不变。
7. 失败保留工作副本/原文件/证据，不伪造成功。

## 5. 文件落点（预计）

| 文件 | 内容 |
|---|---|
| `src/core/tool-handlers/document.js` | 新增 apply/verify/save Handler |
| `src/core/result-verifier.js` | ResultVerifier（若尚未存在） |
| `src/core/document-tool-runtime.js` | 注册写工具、审批门、Runtime 组合 |
| `src/core/agent-run-approval-service.js` | Save Approval 签发路径核对 |
| `src/core/tool-runtime.js` | 写模式/证据校验接线 |
| `tests/b3-*.test.mjs` | 端到端与故障注入 |

具体签名以现有实现为准，不改变 v3 的安全语义。

## 6. 验收矩阵（B3-01 .. B3-12）

| ID | 场景 | 期望 |
|---|---|---|
| B3-01 | Apply 正常审批 | 工作副本生成；target 字节不变；tool_call 成功 |
| B3-02 | Apply 无 Approval | 拒绝；无工作副本；审计拒绝 |
| B3-03 | Verify 通过 | 验证记录落库；返回 checks/evidence |
| B3-04 | Verify 失败 | 事务 `verify_failed`；Save 被拒绝 |
| B3-05 | Save 使用 Apply token | 拒绝 |
| B3-06 | Save 正常审批 | C3.1 安全链完成；Version + Receipt；target 更新 |
| B3-07 | Save 无独立 Save Approval | 拒绝 |
| B3-08 | 审批等待期间外部修改 | 拒绝/冲突；不覆盖 |
| B3-09 | 崩溃后恢复再执行 | 不重复 Apply/Save；B2 claim 语义保持 |
| B3-10 | ResultVerifier 证据缺失/冲突 | failed，不得 succeeded |
| B3-11 | Handler 自报成功但业务证据不符 | failed |
| B3-12 | Token/密钥不出现在 Wait/Ticket/ToolResult/DB/审计/日志 | 通过 |

## 7. 需要确认的边界问题

1. Save Approval 在 Loop 中的获取方式：宿主在 save Wait 上签发，还是独立的 save 审批入口？
2. `document.save` 的 `expectedVersionId`/`contentHash` 由谁提供，模型能否篡改？
3. ResultVerifier 的 proofKind 清单：Version、Receipt、identity、backup、file hash 是否全部强制？
4. Apply Handler 是否允许在失败时调用 `recoverApply`，还是只返回失败交给 Recovery？
5. B3 是否需要最小 UI 入口，还是只做 API/Handler + 测试？

这些问题确认后再写代码。
