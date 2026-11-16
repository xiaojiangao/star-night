# M5.3-B B1 实施报告

> 日期：2026-11-16
> 状态：**B1 已验收冻结（2026-11-16）；B2.1 进行中**。
> 设计基线：`docs/M5_3_B_WRITE_HANDLERS_DESIGN.md` v3（已冻结）。
> 说明：B1 通过不代表 M5.3-B 完成；Apply/Verify/Save、waiting_approval、Kill Switch 均未实现。

## 0. 验收记录

- **2026-11-16：B1 正式验收通过，冻结 B1 完成边界，允许进入 B2。**
- 验收范围：B1.1–B1.5、权限边界、负向测试、审计所有权、Proposal 与文件完整性、架构 lint、全量回归。
- 全量回归报告值 **474/474**（由本报告提供，非验收人独立环境重跑）。
- 已知限制：真实 Provider 未验证；Approval Token 尚无专门日志扫描器。两项不阻塞 B1，但必须在后续发布门禁补齐。
- B1 冻结后开放：`document.open`、`document.propose_edit`、`document.get_proposal`、受控 Tool Loop。
- B1 冻结后仍未开放：`apply_edit`、`verify_edit`、`save`、`waiting_approval/resume`、Kill Switch/统一撤销。

## 1. B1 范围与提交

| 子阶段 | 内容 | 提交 |
|---|---|---|
| B1.1 | Registry `audit` 元数据 + 六个 Document 工具 Schema | `58f47a7` |
| B1.2 | ToolRuntime 写模式、ApprovalGate、ApprovalGrant 绑定 | `c609ba5` |
| B1.3 | `document.open` 只读会话 | `422b587` |
| B1.4 | `document.propose_edit` / `document.get_proposal` | `3e9af3d` |
| B1.5 | Agent Loop 集成、架构 lint、回归验收 | `36ba0a2` |
| 证据补强 | symlink/junction、Loop 伪造工具、Proposal identity 断言 | 本次提交 |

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
npm run test:document-open     7/7
npm run test:document-propose  6/6
npm run test:document-b1       3/3
npm test                     474/474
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

## 5. 验收证据索引

| 核验点 | 证据 |
|---|---|
| Runtime 权限边界 | `B1.3-05`：直接提交 Apply/Verify/Save → `TOOL_NOT_FOUND`，Handler 不存在；`B1.5-02`：Registry 只有 read+open/propose/get；`B1.5-03`：模型经 Loop 提交 `document.apply_edit` 与伪造 `document.delete_all` → `TOOL_NOT_EXPOSED`，审计为 denied，未创建 EditTransaction；既有 M5-02：未知工具拒绝并审计 |
| ApprovalGrant | `B1.2-03`：匹配 Grant/token 才执行；`B1.2-04`：callId/tool/argsHash/kind/identity/device/waitId 任一不匹配拒绝；`B1.2-05`：Grant 缺 token 或 token 缺 Grant 拒绝；`B1.2-10`：非审批工具拿不到 Grant/token。token 只存在于 context，不进入 args/ToolResult/tool_calls；既有 M5-14 覆盖敏感参数脱敏 |
| 审计所有权 | `B1.2-03`：`audit=runtime` 成功写一条 tool_call；`B1.2-08`：`audit=handler` 成功不重复写；`B1.2-09`：handler 前置拒绝仍写 denied 审计；`B1.2-06`：Gate 错误/缺失拒绝且不执行 Handler |
| Document Session 路径 | `B1.3-03`：`.startnight`、敏感文件、`../`、绝对路径拒绝；`B1.3-06`：文件符号链接（lstat 拒绝）；`B1.3-07`：目录 junction/链接指向外部（realpath 越界拒绝）。实现不是纯词法检查：DocumentService 使用 lstat 拒绝符号链接，并对 realpath 做工作区包含校验 |
| Proposal | `B1.4-01`：Proposal 行存在、`created_by='agent'`、`run_id` 关联、`base_version_id/base_content_hash/base_identity_hash/identity_support` 非空、无 EditTransaction、用户文件不变；`B1.4-03`：find 不存在/多处匹配拒绝；`B1.4-04`：documentId/baseVersionId 声明不一致拒绝；`B1.4-05`：二进制拒绝；`B1.4-06`：stale 会话拒绝 |
| Agent Loop | `B1.5-01`：Mock Provider 驱动 `open → propose → get`，断言顺序、结果、tool_calls 审计与 DB 状态，不只依赖模型文本；`B1.5-03`：伪造写工具经 Loop 被拒绝、审计 denied、无用户文件/事务变化 |

B1 安全限制（不宣称已解决）：

- 符号链接与 Windows junction 已在当前 Windows/NTFS 环境测试；其他 reparse point、SMB/FAT、ACL、ADS 仍不在 B1 验证范围。
- token 不进日志是架构约束（context 不写 tool_calls；日志不含 context）加既有 M5-14 脱敏测试的结果，B1 没有专门的日志扫描器。
- 真实 Provider 仍未验证；B1 的 Loop 证据来自 MockToolProvider + 真实 ToolRuntime/DB/文件系统。

## 6. B1 出口判断

B1 已证明：

- Agent 可以在受控 ToolRuntime 上打开文件、生成单文件提案、读取审阅状态。
- 全链路没有用户文件写入、没有 EditTransaction、没有 Approval 签发。
- 写工具仍未暴露，C3.1 安全链未被调用。

B1 未证明：

- Agent 能 Apply/Verify/Save。
- waiting_approval 能暂停/恢复。
- 写操作有审批、幂等与业务证据。

**结论：B1 可以进入验收评审；通过后再启动 B2，不得提前宣称写工具链完成。**

## 7. 一句话

**B1 只把“看到文件、提出提案、读取审阅”接进受控工具循环；用户文件仍然没有任何 Agent 写入路径。**
