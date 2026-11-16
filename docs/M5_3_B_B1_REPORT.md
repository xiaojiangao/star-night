# M5.3-B B1 实施报告

> 日期：2026-11-16
> 状态：**B1 已实现，待验收；B2 未启动**。
> 设计基线：`docs/M5_3_B_WRITE_HANDLERS_DESIGN.md` v3（已冻结）。
> 说明：B1 通过不代表 M5.3-B 完成；Apply/Verify/Save、waiting_approval、Kill Switch 均未实现。

## 1. B1 范围与提交

| 子阶段 | 内容 | 提交 |
|---|---|---|
| B1.1 | Registry `audit` 元数据 + 六个 Document 工具 Schema | `58f47a7` |
| B1.2 | ToolRuntime 写模式、ApprovalGate、ApprovalGrant 绑定 | `c609ba5` |
| B1.3 | `document.open` 只读会话 | `422b587` |
| B1.4 | `document.propose_edit` / `document.get_proposal` | `47a0093` |
| B1.5 | Agent Loop 集成、架构 lint、回归验收 | 本次提交 |

## 2. 已实现

### 2.1 Registry / Schema

- 新增 `document.open/propose_edit/get_proposal/apply_edit/verify_edit/save` 定义。
- 写工具强制 `approval=always`、`verification=business-proof`、`proofKind`。
- `apply_edit/save` 标记 `audit='handler'`；其余 Document 工具 `audit='runtime'`。
- Registry 新增 `audit` 所有权字段；只允许 write/exec 使用 `handler` 审计。
- **只有定义与 Schema，没有写 Handler。**

### 2.2 ToolRuntime 写模式

- `allowWrite` 默认 `false`；原有只读调用行为不变。
- 写模式允许 `none/read/proposal/session/write`；仍拒绝 `exec/external`。
- 新增宿主注入的 `ApprovalGate`（函数或 `{ describe }`）。
- 新增 `ApprovalGrant` 七元组匹配：waitId/modelCallId/tool/argsHash/kind/identity/device。
- 无匹配 Grant/token 返回 `awaiting_approval`，不调用 Handler。
- token 只交给匹配的原始调用；非审批工具自动剥离 Grant/token。
- `audit='runtime'` 由 Runtime 写 tool_call；`audit='handler'` 不重复写，Handler 用 `auditCallId` 关联。
- **Runtime 不签发 Approval，不写用户文件。**

### 2.3 Document Handler

- `document.open`：只创建只读 Session；拒绝 `.startnight`、敏感文件、越界/绝对路径；二进制 `formatSupportsEdit=false`。
- `document.propose_edit`：复用 M4 find/replace 定位；校验 documentId/baseVersion/stale/文本格式；只创建 Proposal，不写用户文件、不创建 EditTransaction。
- `document.get_proposal`：只读投影 Proposal 与当前 Review Acceptance；模型参数不能伪造 accepted。
- Document Runtime 只注册：六个只读工具 + `open/propose/get`。
- **Apply/Verify/Save 未注册，不可执行。**

### 2.4 Agent Loop 集成

- Tool Loop 在 `runtime.allowWrite=true` 时暴露 `none/read/proposal/session` 工具。
- 仍不暴露 `write` 工具；Apply/Save 仍不可见。
- write-capable 路径的 system prompt 明确：不得直接写用户文件，Apply/Save 必须宿主逐次授权。
- 集成测试完成 `open → propose → get`，用户文件未变化、无 EditTransaction。

## 3. 测试与回归

```text
npm run test:document-tools    9/9
npm run test:tool-write       13/13
npm run test:document-open     5/5
npm run test:document-propose  6/6
npm run test:document-b1       2/2
npm test                     471/471
npm run arch:lint            PASS
```

关键证据：

- Proposal 行 `created_by='agent'`、`run_id` 关联 Run。
- 无 `edit_transactions` 行。
- 用户文件内容 hash/字节不变。
- `tool_calls` 记录 open/propose/get，状态 succeeded。
- 越界/敏感/内部路径、stale 会话、find 歧义均拒绝。

## 4. 明确未实现 / 边界

| 项目 | 状态 |
|---|---|
| `document.apply_edit` / `verify_edit` / `save` | ⛔ B2/B3 |
| `waiting_approval` / resume / agent_run_waits | ⛔ B2 |
| Approval 签发/消费/撤销服务接入 | ⛔ B2/B3 |
| ResultVerifier（M5-22） | ⛔ B3 |
| Kill Switch 统一撤销、`project_execution_controls` | ⛔ B4 |
| Session 全生命周期清理 | ⛔ B4 |
| 真实 Provider | 未验证；B1 只用 MockToolProvider |
| 跨 Agent / Memory taint | 未接入 |

其他已知边界：

- `document.open` 会让 DocumentService 在 `.startnight` 内创建会话/快照记录；这不是用户文件写入。
- `get_proposal` 暂不返回 `transactionId`；B2 接入事务后再补。
- Document Runtime 的 `contextDefaults` 只授予 read/propose 能力；B2/B3 再扩展 apply/verify/save。
- B1 的 `allowWrite=true` 只用于放行 session/proposal sideEffect，不代表写工具可用。

## 5. B1 出口判断

B1 已证明：

- Agent 可以在受控 ToolRuntime 上打开文件、生成单文件提案、读取审阅状态。
- 全链路没有用户文件写入、没有 EditTransaction、没有 Approval 签发。
- 写工具仍未暴露，C3.1 安全链未被调用。

B1 未证明：

- Agent 能 Apply/Verify/Save。
- waiting_approval 能暂停/恢复。
- 写操作有审批、幂等与业务证据。

**结论：B1 可以进入验收评审；通过后再启动 B2，不得提前宣称写工具链完成。**

## 6. 一句话

**B1 只把“看到文件、提出提案、读取审阅”接进受控工具循环；用户文件仍然没有任何 Agent 写入路径。**
