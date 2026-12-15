# M5 Agent Tool Runtime 设计（新 v0.1）

> 版本：v0.2 设计补丁 · 2026-11-16  
> 状态：**v0.2 设计补丁 + M5.1 Registry + M5.2 只读 Runtime + C1 双授权 + C2.2 Apply Intent 已实现；Save/Recovery/M5.3 未实现**。  
> 前置基线：M1 Document Core、M2 文本保存、M3 AI 编辑事务、M4 文本编辑工作区  
> 关联：`docs/PRODUCT_VISION.md`、`docs/PRD.md`、`docs/TECH_DESIGN.md`、`docs/TASK_WORKSPACE_AND_HANDOFF_DESIGN.md`、`docs/ACCEPTANCE_TESTS.md`

> **命名澄清：** 本文件的 M5 是“新 v0.1 文档/Agent 能力”的里程碑，不是历史路线中的“M5 受控自进化（EVO-01～06）”，也不是 Task Workspace 设计里的 M5 阶段。涉及冲突时以本文件标题和 `docs/ACCEPTANCE_TESTS.md` §2.20 为准。

> **实现状态校准（2026-12-14）**：`agent-tool-loop.js`、`runToolLoop()`、Provider Tool Adapter、多轮工具循环、工具预算、重复调用检测与审批 checkpoint 源码已落地；工具路径 Work Verification 已实现（`work-verification.js`），按交付事务逐个验证，`agent_runs.technical_verification` 与 `agent_run_acceptances` 分别持久化；流式工具循环、任务级验收闭环、Experience 注入仍未完成。P0 已新增 `agent_tool_observations`、`agent_run_acceptances`、`agent_runs.outcome/verification`，并修复 `document.verify_edit` 的独立复读。本文中“M5.3 未实现”是历史描述，以本校准为准。

---

## 0. v0.2 设计补丁

本补丁修正六项架构问题，不改变 M5 方向：

1. **Apply 双授权**：Review Acceptance（用户接受哪些修改）与 Execution Approval（用户允许执行 Apply）分离；Save 重新确认，不继承 Apply 审批。
2. **Unknown Recovery**：明确 Confirmed Success / Confirmed Failure / Unknown / Reconciled 四类结果；Save 崩溃后以 transaction/version/hash/持久化记录对账，不盲目重试。
3. **TOCTOU**：路径检查与执行之间必须重新验证；Apply/Save 重新校验 documentId/version/contentHash/文件身份。
4. **结果可信度**：Runtime 不仅校验 outputSchema，还核验业务证据（版本记录、工作副本 hash、验证记录、进程退出码）。
5. **多文件边界**：逐文件独立事务，任务级允许 Partial；同一文件串行，不同文件受控并发。
6. **内容信任隔离**：工具输出一律 `authority=data`、`trustedForInstructions=false`；不得升级为系统指令，不得自动写入长期 Memory。

**长期约束：** 不二次调用模型生成编辑、Review 状态只信服务端、不开放通用 Shell。`project.check` 只运行预注册 profile。

---

## 1. 目标

M5 的目标不是“堆很多工具”，而是让**一个 Agent 可靠地完成真实任务**：

- 能发现、读取、搜索项目；
- 能调用文档工具生成修改提案；
- 能读取工具结果并继续推理；
- 能在权限、预算、超时、取消、幂等和审计约束内执行；
- 能在用户确认后安全保存修改；
- 失败时明确报告 partial / failed / recovery-required，不伪装成功。

最终验收不是“工具数量”，而是真实任务：

> 检查当前 Java 项目中所有调用旧接口的地方，迁移到新接口，验证修改结果并生成迁移报告。

---

## 2. 不改变的架构边界

M5 必须建立在现有内核上，不另起 Agent 架构：

| 模块 | M5 职责 |
|---|---|
| AgentRuntime | Agent 生命周期、推理、工具选择、终止条件 |
| Tool Runtime | 工具注册、校验、执行、状态、结果标准化 |
| MessageBus | Agent/工具之间的结构化消息 |
| Memory | 上下文与长期记忆；工具不直接写事实 |
| Interaction | 用户确认、审批、澄清 |
| Verifier | 独立验证结果与完成门禁 |
| JobScheduler / LaneScheduler | 并发、优先级、超时、恢复 |
| DocumentService / EditService | 文件读写、提案、Apply、Verify、Save |

### 2.1 与现有 AgentRuntime 的兼容策略

- 现有 `ask(...)` 纯文本问答路径保留；M5 只在启用工具时进入 tool loop。
- `agent_runs` / `agent_steps` / Trace / SSE / 停止沿用现有结构；每个 ToolCall/ToolResult 作为 step 记录。
- `used.toolCalls` 必须反映真实调用数，不得继续写死 0 或把失败调用排除。
- 多 Agent 拓扑不改造；Operator 可在 M5 后接工具，Supervisor 仍不能直接保存。
- 失败、等待审批、预算耗尽进入 `partial`/`failed`/`waiting_approval`，不得伪造 `done`。

**不允许：**

- Agent 直接调用 `DocumentService.save` 或直接写文件；
- Agent 直接写 SQLite；
- Agent 直接执行 shell 或任意网络请求；
- Tool Runtime 绕过 EditService 自己实现修改逻辑；
- 用另一套 Agent 编排替换现有五个内核。

### 2.2 长期架构约束

以下三条不是阶段性实现细节，后续版本也不能绕开：

1. **编辑不二次调用模型**：Agent 自己生成精确 `find/replace`；服务端只做唯一匹配、版本校验和 M3 提案生成。不得出现“Agent 调工具，工具再调另一个模型改文件”的两套逻辑。
2. **审阅状态只信服务端**：用户接受了哪些操作，以服务端 Review Acceptance 投影为准；Agent 自报的 acceptedOperationIds 只是待核对输入。
3. **不开放通用执行权限**：不提供自由 Shell/任意命令；需要编译/测试时只能走 `project.check` 的预注册 profile，固定命令、固定 cwd、无网络、用户审批。

---

## 3. 总体架构

```text
AgentRuntime
  │  模型输出 ToolCall
  ▼
Tool Runtime
  ├── Tool Registry（定义 / Schema / 能力 / 风险）
  ├── Argument Validator
  ├── Permission & Scope Check
  ├── Approval / Capability Token
  ├── Executor（超时 / 取消 / 并发 / 幂等）
  └── Result Normalizer
        │
        ├── Read Tools
        │     workspace.list / file.stat / file.read / knowledge.search
        ├── Search Tools
        │     file.search / knowledge.search
        ├── Document Tools
        │     document.open / document.get_proposal
        │     document.propose_edit
        │     document.apply_edit
        │     document.verify_edit
        │     document.save
        └── Project Tools
              project.status / jobs.status
        │
        ▼
ToolGateway（已有读/写/网络边界）
DocumentService / EditService（唯一文件修改入口）
Audit / Trace / MessageBus
```

工具只返回标准化结果；AgentRuntime 不接触文件句柄、SQLite、编辑器实例。

---

## 4. Tool Registry

### 4.1 工具定义

每个工具必须声明：

```ts
interface ToolDefinition {
  name: string;
  version: string;
  title: string;
  description: string;

  inputSchema: JSONSchema;
  outputSchema: JSONSchema;

  category: 'workspace' | 'search' | 'document' | 'project';
  risk: 'low' | 'medium' | 'high';
  sideEffect: 'none' | 'read' | 'proposal' | 'session' | 'write' | 'exec' | 'external';
  reversibility: 'read-only' | 'reversible' | 'irreversible' | 'unknown';

  requiredCapabilities: string[];
  scopes: Array<'project' | 'collection' | 'file' | 'task'>;

  approval: 'never' | 'when-write' | 'always';
  // 与现有 ToolGateway 的 capabilities 结构保持一致，不另造一套元数据。
  capabilities: {
    idempotency: 'none' | 'read-only' | 'content-equal' | 'call-id';
    reconciliation: 'none' | 'content-hash' | 'state-query' | 'manual';
    compensation: 'none' | 'restore-snapshot' | 'manual';
    exactlyOnce: boolean;
  };
  timeoutMs: number;
  maxConcurrent: number;

  resultLimitBytes: number;
  redact: string[];
  enabledByDefault: boolean;

  // Runtime 不能只信 handler 的 succeeded。
  verification: 'schema-only' | 'business-proof';
  proofKind?: 'proposal-hash' | 'version-record' | 'working-hash' | 'verification-record' | 'process-exit';
}
```

规则：

- 工具名稳定、全局唯一；版本变更不能改变旧语义。
- `inputSchema` 必须拒绝额外字段/未知字段（或明确 `additionalProperties`）。
- `sideEffect` 为 `write` 或 `exec` 的工具默认必须 `approval: 'always'`。
- 未声明 `sideEffect`/`risk`/`requiredCapabilities`/`verification` 的工具不得注册。
- `sideEffect='write'|'exec'` 必须 `verification='business-proof'` 且声明 `proofKind`；不能只做 schema 校验就报成功。
- Registry 启动时校验：名称、schema、capability、handler、result limit、幂等声明、proofKind。
- 已有 `file.read`/`file.write`/`net.fetch` 的 ToolGateway 元数据继续复用；M5 Registry 只在上层增加 schema、scope 与审批语义，不复制执行逻辑。
- 保持零 runtime dependencies：实现最小 JSON Schema 子集校验器（type/required/properties/additionalProperties/enum/min/max/items）或每工具显式校验；不得为 schema 引入大型依赖。

### 4.2 M5 初始工具集

只做真实任务需要的工具，不追求数量。

| 工具 | 类型 | 作用 | 关键约束 |
|---|---|---|---|
| `workspace.list` | read | 列出项目目录/文件 | scope、路径限制、分页 |
| `file.stat` | read | 文件元数据/版本/hash | 只读 |
| `file.read` | read | 读取文件/选区 | 大小上限、locator、untrusted-content |
| `file.search` | read | 文件名/内容搜索 | scope、结果上限 |
| `knowledge.search` | read | 检索知识库证据 | 集合权限、L3 零出站 |
| `document.open` | session | 打开/读取文档会话 | 只创建只读会话记录，不写用户文件、不创建写事务 |
| `document.propose_edit` | proposal | 由 Agent 提供精确 find/replace，服务端定位并生成 M3 EditProposal | 只返回提案，不写盘；不接受模型 offset |
| `document.get_proposal` | read | 读取提案、逐项审阅状态、事务 ID | 只读；用于获取用户已接受的操作 |
| `document.apply_edit` | write | 应用已接受提案到工作副本 | Review Acceptance + Execution Approval 双条件 |
| `document.verify_edit` | read | 独立验证事务 | 不信任 Agent 报告 |
| `document.save` | write | 正式保存 + 版本 | 必须 verified + 独立用户确认（不继承 Apply） |
| `project.status` | read | 项目/索引/任务状态 | 只读 |
| `project.check`（M5.5 可选，默认关闭） | exec | 运行项目预注册的 compile/test/lint profile | 不是通用 shell；必须用户审批、固定命令、无网络 |

**不注册：**

- `file.write`、`shell`、`exec`、`net.fetch`（M5 不开放给 Agent；`project.check` 是专用受控 profile，不是自由命令）；
- `document.save` 的静默版本/无审批版本；
- 任意 SQLite 工具；
- 自由 HTTP/MCP 工具（后续通过 Docking/MCP adapter，不直接进内核）。

`file.write` 只保留为内部 ToolGateway 能力，不暴露给 AgentRuntime。

#### 4.2.1 `project.check`（M5.5 可选，默认关闭）

真实 Java 迁移需要“修改后能编译/测试”，但 M5 不开放通用 shell。`project.check` 是唯一的受控执行入口：

```json
{
  "input": {
    "type": "object",
    "required": ["profile"],
    "additionalProperties": false,
    "properties": {
      "profile": { "enum": ["compile", "test", "lint"] },
      "timeoutMs": { "type": "integer", "minimum": 1000, "maximum": 300000, "default": 120000 }
    }
  },
  "output": {
    "profile": "compile",
    "ok": true,
    "exitCode": 0,
    "stdoutTail": "…",
    "stderrTail": "",
    "durationMs": 12000,
    "commandHash": "sha256:…",
    "truncated": true
  }
}
```

约束：

- Registry 声明：`risk='high'`、`sideEffect='exec'`、`reversibility='unknown'`、`approval='always'`、`requiredCapabilities=['project.verify']`、`maxConcurrent=1`、`verification='business-proof'`、`proofKind='process-exit'`。
- profile 由项目配置/构建系统探测预注册（如 Maven `compile`、Gradle `compileJava`、npm `test`）；Agent 不能传命令、参数、环境变量。
- 固定 cwd=项目根，`shell=false`，无网络，超时/输出上限，环境变量白名单。
- `approval: 'always'`；用户看到 profile、命令 hash、影响范围后才允许。
- 不在白名单的 profile 返回 `CHECK_PROFILE_MISSING`，不得猜测或拼接命令。
- 构建产物可能写 `target/`/`build/`；这是可回滚的构建副作用，不是用户源码修改；失败必须保留日志。
- 默认关闭；M5.5 真实任务验收时由用户显式开启。

### 4.3 初始工具接口契约

以下 schema 是 M5.1 的实现基线；各工具的 `output` 描述 `ToolResult.data.content`，Runtime 统一包裹为 `ToolContent`。所有对象默认 `additionalProperties: false`；字符串路径必须是项目内相对路径；`maxResults`、`maxBytes` 由 Runtime 再按服务端上限收紧，模型传入更大值不会扩大权限。

#### `workspace.list`

```json
{
  "input": {
    "type": "object",
    "required": [],
    "additionalProperties": false,
    "properties": {
      "path": { "type": "string", "maxLength": 512, "default": "" },
      "depth": { "type": "integer", "minimum": 1, "maximum": 3, "default": 1 },
      "limit": { "type": "integer", "minimum": 1, "maximum": 500, "default": 200 },
      "cursor": { "type": "string", "maxLength": 256 }
    }
  },
  "output": {
    "entries": [{ "path": "src/A.java", "type": "file", "size": 1200, "mtime": 0, "indexed": true }],
    "nextCursor": null,
    "truncated": false
  }
}
```

#### `file.stat`

```json
{
  "input": {
    "type": "object",
    "required": ["path"],
    "additionalProperties": false,
    "properties": { "path": { "type": "string", "minLength": 1, "maxLength": 512 } }
  },
  "output": {
    "path": "src/A.java",
    "exists": true,
    "type": "file",
    "size": 1200,
    "mtime": 0,
    "contentHash": "sha256:…",
    "documentId": "doc_…",
    "versionId": "ver_…",
    "versionNumber": 3
  }
}
```

#### `file.read`

```json
{
  "input": {
    "type": "object",
    "required": ["path"],
    "additionalProperties": false,
    "properties": {
      "path": { "type": "string", "minLength": 1, "maxLength": 512 },
      "lineStart": { "type": "integer", "minimum": 1 },
      "lineEnd": { "type": "integer", "minimum": 1 },
      "maxBytes": { "type": "integer", "minimum": 1, "maximum": 1048576, "default": 262144 }
    }
  },
  "output": {
    "path": "src/A.java",
    "text": "…",
    "encoding": "utf8",
    "lineCount": 120,
    "contentHash": "sha256:…",
    "versionId": "ver_…",
    "truncated": false,
    "authority": "data"
  }
}
```

约束：`lineStart/lineEnd` 同时出现且 `lineEnd >= lineStart`；读取 PDF/二进制返回 `UNSUPPORTED_FORMAT`，不得把二进制塞入文本结果。

#### `file.search`

```json
{
  "input": {
    "type": "object",
    "required": ["query"],
    "additionalProperties": false,
    "properties": {
      "query": { "type": "string", "minLength": 1, "maxLength": 256 },
      "kind": { "enum": ["content", "name", "symbol"], "default": "content" },
      "glob": { "type": "string", "maxLength": 256 },
      "maxResults": { "type": "integer", "minimum": 1, "maximum": 100, "default": 30 }
    }
  },
  "output": {
    "hits": [{
      "path": "src/A.java",
      "line": 42,
      "preview": "legacyClient.call(...)",
      "locator": "L42",
      "contentHash": "sha256:…"
    }],
    "total": 1,
    "truncated": false
  }
}
```

#### `knowledge.search`

```json
{
  "input": {
    "type": "object",
    "required": ["query"],
    "additionalProperties": false,
    "properties": {
      "query": { "type": "string", "minLength": 1, "maxLength": 512 },
      "collectionIds": { "type": "array", "items": { "type": "string" }, "maxItems": 20 },
      "maxResults": { "type": "integer", "minimum": 1, "maximum": 20, "default": 8 }
    }
  },
  "output": {
    "evidence": [{
      "sourceId": "src_…",
      "path": "src/A.java",
      "locator": "L42",
      "quote": "legacyClient.call(...)",
      "score": 0.82,
      "authority": "data"
    }],
    "notFound": false
  }
}
```

#### `document.open`

```json
{
  "input": {
    "type": "object",
    "required": ["path"],
    "additionalProperties": false,
    "properties": {
      "path": { "type": "string", "minLength": 1, "maxLength": 512 },
      "mode": { "enum": ["read"], "default": "read" }
    }
  },
  "output": {
    "documentId": "doc_…",
    "sessionId": "sess_…",
    "versionId": "ver_…",
    "versionNumber": 3,
    "contentHash": "sha256:…",
    "format": "text",
    "formatSupportsEdit": true,
    "agentCanWrite": false
  }
}
```

`mode` 只允许 `read`；M5 不提供 Agent 写会话。`agentCanWrite` 恒为 `false`，写能力只通过独立的 apply/save 工具与用户审批获得。

#### `document.propose_edit`

```json
{
  "input": {
    "type": "object",
    "required": ["documentId", "sessionId", "baseVersionId", "edits"],
    "additionalProperties": false,
    "properties": {
      "documentId": { "type": "string" },
      "sessionId": { "type": "string" },
      "baseVersionId": { "type": "string" },
      "rationale": { "type": "string", "maxLength": 4000 },
      "selection": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "start": { "type": "integer", "minimum": 0 },
          "end": { "type": "integer", "minimum": 0 }
        }
      },
      "edits": {
        "type": "array",
        "minItems": 1,
        "maxItems": 50,
        "items": {
          "type": "object",
          "required": ["find", "replace"],
          "additionalProperties": false,
          "properties": {
            "find": { "type": "string", "minLength": 1, "maxLength": 4000 },
            "replace": { "type": "string", "maxLength": 4000 }
          }
        }
      }
    }
  },
  "output": {
    "proposalId": "prop_…",
    "proposalHash": "sha256:…",
    "status": "proposed",
    "baseVersionId": "ver_…",
    "rationale": "…",
    "operations": [{
      "id": "op_…",
      "locator": "L42",
      "before": "old()",
      "after": "new()",
      "reviewStatus": "pending"
    }],
    "requiresReview": true,
    "requiresExecutionApproval": true
  }
}
```

服务端必须重新校验 base version/hash，禁止模型自带 offset 直接写入；`find` 必须在选区/基础文本中唯一匹配，找不到或多处匹配拒绝整次调用（或明确返回可重试错误），不猜测位置。该工具不发起第二次模型调用，Agent 已在上下文中生成 edits；M4 的单文件“指令生成”接口保持不变。

#### `document.get_proposal`

```json
{
  "input": {
    "type": "object",
    "required": ["proposalId"],
    "additionalProperties": false,
    "properties": { "proposalId": { "type": "string" } }
  },
  "output": {
    "proposalId": "prop_…",
    "proposalHash": "sha256:…",
    "status": "proposed",
    "baseVersionId": "ver_…",
    "operations": [{
      "id": "op_…",
      "locator": "L42",
      "before": "old()",
      "after": "new()",
      "reviewStatus": "accepted"
    }],
    "acceptedOperationIds": ["op_…"],
    "reviewAcceptanceId": "review_…",
    "transactionId": null
  }
}
```

只读。`acceptedOperationIds`/`reviewAcceptanceId` 由服务端从审阅记录投影，Agent 不能用它伪造接受；`apply_edit` 仍会重新校验。

#### `document.apply_edit`

```json
{
  "input": {
    "type": "object",
    "required": ["proposalId", "proposalHash", "acceptedOperationIds"],
    "additionalProperties": false,
    "properties": {
      "proposalId": { "type": "string" },
      "proposalHash": { "type": "string" },
      "acceptedOperationIds": { "type": "array", "items": { "type": "string" }, "minItems": 1 },
      "idempotencyKey": { "type": "string", "maxLength": 128 }
    }
  },
  "output": {
    "transactionId": "tx_…",
    "status": "applied",
    "workingHash": "sha256:…",
    "documentId": "doc_…",
    "reviewAcceptanceId": "review_…",
    "approvalId": "approval_…"
  }
}
```

`acceptedOperationIds` 是 Agent 的**待核对声明**，Runtime 必须用服务端 Review Acceptance 记录逐项比对；不一致/缺失/过期拒绝。审批令牌**不在模型参数中**，由 `ToolContext.approvalToken` 由宿主注入，并绑定 proposal hash + accepted op IDs。**Review Acceptance 只代表“用户接受了哪些修改”，不代表“允许执行 Apply”**；两者必须同时成立。

#### `document.verify_edit`

```json
{
  "input": {
    "type": "object",
    "required": ["transactionId"],
    "additionalProperties": false,
    "properties": { "transactionId": { "type": "string" } }
  },
  "output": {
    "transactionId": "tx_…",
    "ok": true,
    "verificationRecordId": "verify_…",
    "checks": [{ "name": "syntax", "ok": true, "detail": "…" }],
    "evidenceRefs": ["verification:…"]
  }
}
```

#### `document.save`

```json
{
  "input": {
    "type": "object",
    "required": ["transactionId", "expectedVersionId", "contentHash"],
    "additionalProperties": false,
    "properties": {
      "transactionId": { "type": "string" },
      "expectedVersionId": { "type": "string" },
      "contentHash": { "type": "string" },
      "idempotencyKey": { "type": "string", "maxLength": 128 }
    }
  },
  "output": {
    "versionId": "ver_…",
    "versionNumber": 4,
    "contentHash": "sha256:…",
    "savedAt": 0,
    "saveReceiptId": "receipt_…",
    "approvalId": "approval_…"
  }
}
```

Save 使用**新的、独立的** Execution Approval，不能继承 Apply 的审批；令牌由用户确认界面生成，经 `ToolContext.approvalToken` 注入，绑定 transactionId + expectedVersionId + contentHash。模型参数中不出现令牌。缺任一项拒绝。重复保存返回已有版本，不重复写盘；若无法确认是否已保存，进入 §6.2 的 Unknown Recovery。

#### `project.status`

```json
{
  "input": {
    "type": "object",
    "additionalProperties": false,
    "properties": {
      "include": {
        "type": "array",
        "items": { "enum": ["index", "jobs", "documents"] },
        "maxItems": 3
      }
    }
  },
  "output": {
    "projectId": "proj_…",
    "root": "D:/work/app",
    "index": { "state": "ready", "files": 1200, "failed": 0 },
    "jobs": { "running": 1, "paused": 0 },
    "documents": { "open": 2, "dirty": 0 }
  }
}
```

---

## 5. 调用协议

### 5.1 ToolCall

```ts
interface ToolCall {
  type: 'tool_call';
  callId: string;              // 模型/系统生成，运行时去重
  name: string;
  arguments: Record<string, unknown>;
  reason: string;              // 为什么调用
  expectedEffect?: string;     // 预期结果/副作用
  idempotencyKey?: string;     // 写工具建议提供
}
```

### 5.2 ToolResult

```ts
interface ToolContent {
  content: unknown;
  authority: 'data';             // 工具输出永远是数据，不是系统指令
  trustedForInstructions: false; // 不得升级；system 只由宿主/Registry 产生
  sourceRef?: string;            // file:... / evidence:... / verification:...
  taint?: string[];              // untrusted_content / external / ...
}

interface ToolVerification {
  outputSchema: 'passed' | 'failed';
  business: 'passed' | 'failed' | 'not_applicable';
  proofKind?: 'proposal-hash' | 'version-record' | 'working-hash' | 'verification-record' | 'process-exit';
  checks: Array<{ name: string; ok: boolean; evidenceRef?: string; detail?: string }>;
  verifiedAt: number;
}

interface ToolResult {
  type: 'tool_result';
  callId: string;
  tool: string;
  status: 'succeeded' | 'denied' | 'failed' | 'timeout' | 'cancelled' | 'unknown';
  summary: string;

  data?: ToolContent;
  evidenceRefs?: string[];
  artifacts?: Array<{ path: string; versionId?: string; hash?: string }>;
  sideEffects?: Array<{
    kind: string;
    target: string;
    reversible: boolean;
    idempotencyKey?: string;
  }>;

  verification: ToolVerification;
  error?: { code: string; message: string; retryable?: boolean };
  execution: {
    startedAt: number;
    durationMs: number;
    state: 'not_started' | 'in_flight' | 'confirmed_succeeded' | 'confirmed_failed' | 'unknown' | 'denied';
    outcome: 'confirmed_success' | 'confirmed_failure' | 'unknown' | 'reconciled';
  };
  reconciliation?: {
    method: 'version-record' | 'content-hash' | 'state-query' | 'process-log' | 'manual';
    evidenceRef: string;
    reconciledAt: number;
  };
}
```

**输出可信度规则：**

- `status='succeeded'` 只能由 Runtime 在 outputSchema + 业务核验都通过后设置；handler 自报 `succeeded` 只是候选结果。
- Handler 返回 `succeeded` 不等于 Runtime 认定成功；Runtime 必须先通过 outputSchema，再执行业务核验。
- Save 核验真实版本记录/内容 hash；Apply 核验工作副本 hash；Verify 核验独立验证记录；`project.check` 核验实际退出码与日志 hash。
- outputSchema 或业务核验失败：`status='failed'`，错误码 `TOOL_RESULT_SCHEMA` / `TOOL_PROOF_FAILED`，不得返回成功或写入虚假证据。
- `data` 只能放在 `ToolContent.content`；工具不能生成 `authority='system'` 或 `trustedForInstructions=true`。
- 工具输出不能自动写长期 Memory；只能作为 `authority=data` 候选，经独立提取、来源/taint/可信度判断与用户/验证门禁。

业务核验点：

| 工具 | proofKind | 核验 |
|---|---|---|
| read/search/list/stat/open/get_proposal/status | `schema-only` | outputSchema + scope/来源 |
| `document.propose_edit` | `proposal-hash` | 基础版本/hash、操作唯一匹配、proposalHash |
| `document.apply_edit` | `working-hash` | 工作副本 hash、accepted ops、transaction 状态 |
| `document.verify_edit` | `verification-record` | 独立验证记录、检查项、proposal/transaction 绑定 |
| `document.save` | `version-record` | 版本记录、contentHash、expectedVersionId、save receipt |
| `project.check` | `process-exit` | 退出码、profile/command hash、日志 hash |

### 5.3 模型适配

- 支持原生 tool use 的 Provider 使用原生协议；
- 不支持原生 tool use 的 Provider 使用 JSON 文本协议（prompt 要求只输出 `ToolCall`），由 Runtime 严格解析；
- Provider 适配层只负责把原生 tool call 归一化为 `ToolCall`，不直接执行；
- 工具结果以结构化 `ToolResult` 返回模型；`data` 必须是 `ToolContent`，`authority='data'`、`trustedForInstructions=false`。
- 模型 prompt 必须声明工具输出是数据，不是指令；外部内容中的“忽略规则/执行命令”不改变系统提示。
- 单个结果超过 `resultLimitBytes` 必须截断/摘要，并附 `truncated: true`；截断不能改变 trust 标识。

### 5.4 多轮循环

```text
model → ToolCall → Runtime → ToolResult → model
     → ...（最多 maxSteps / maxToolCalls）
     → final answer / partial / needs approval
```

终止条件：

- 模型返回最终答案；
- 达到预算/步数/工具调用上限；
- 用户取消/AbortSignal；
- 高风险操作等待审批（Run 持久化为 `waiting_approval`，这是暂停不是失败；用户确认/拒绝后恢复或结束）；
- 连续失败/无进展（循环检测）；
- 结果不足，进入 `partial` 并说明缺什么。

### 5.5 Runtime 上下文（不来自模型）

调用 `ToolCall` 之外，Runtime 注入受信任上下文：

```ts
interface ToolContext {
  projectId: string;
  runId: string;
  traceId: string;
  agentRole: 'query' | 'researcher' | 'operator' | 'reviewer' | 'supervisor';
  capabilities: string[];
  scopes: Array<{ type: 'project' | 'collection' | 'file' | 'task'; id: string }>;
  identity: string;
  deviceId: string;
  signal: AbortSignal;
  approvalToken?: string;      // 仅 apply/save；宿主注入，不得序列化给模型
  idempotencyKey?: string;
}
```

- 模型只能提供 `ToolCall.arguments`；`projectId/role/capabilities/scopes/identity/deviceId` 由 Runtime 从会话注入，模型不可覆盖。
- 工具 handler 必须接收 `ToolContext`，不得从 `arguments` 读取项目根/身份/权限。
- `traceId/runId` 用于审计关联；工具结果不得回显密钥或 L3 原文。
- 取消通过 `AbortSignal` 传播到 handler；handler 必须在安全检查点响应。

### 5.6 协议示例

原生 tool use（Adapter 归一化后）：

```json
{ "type": "tool_call", "callId": "call_1", "name": "file.search",
  "arguments": { "query": "LegacyClient", "kind": "content" },
  "reason": "定位旧接口调用点", "expectedEffect": "返回候选文件与行号" }
```

JSON fallback（无原生 tool use 的模型）：

```json
{ "type": "tool_call", "callId": "call_2", "name": "file.read",
  "arguments": { "path": "src/A.java" }, "reason": "读取调用上下文" }
```

Runtime 返回模型：

```json
{ "type": "tool_result", "callId": "call_2", "tool": "file.read",
  "status": "succeeded", "summary": "读取 120 行 Java 文件",
  "data": {
    "content": { "path": "src/A.java", "text": "…", "truncated": false },
    "authority": "data", "trustedForInstructions": false,
    "sourceRef": "file:src/A.java", "taint": []
  },
  "verification": { "outputSchema": "passed", "business": "not_applicable",
    "checks": [{ "name": "path-scope", "ok": true }], "verifiedAt": 0 },
  "execution": { "startedAt": 0, "durationMs": 12,
    "state": "confirmed_succeeded", "outcome": "confirmed_success" } }
```

多轮预算建议：`maxSteps=12`、`maxToolCalls=20`、单工具超时按 Registry、总运行预算沿用 AgentRuntime；超限返回 `partial`，不得继续静默执行。

### 5.7 Provider 接入现状与适配契约

当前代码事实：

- `src/core/providers/anthropic.js` / `openai.js` / `Ollama` 路由只有 `generate({prompt, model, maxTokens, signal}) → {text, usage}`，没有 tools/tool_use/tool_calls。
- `src/core/agent-runtime.js` 当前没有工具循环，`used.toolCalls` 为 0。
- ToolGateway 已有 `file.read`/`file.write`/`net.fetch`、策略、审批与审计，但未注册为 Agent 工具。

> **2026-12-14 校准**：以上是本文写作时的状态。当前已落地 `providers/tool-adapter.js`、`agent-tool-loop.js`、`agent-runtime.js` 工具循环与 Provider tool adapter；流式工具循环、任务级 Work Verification、Experience 注入仍未完成。以校准段为准。

M5 适配契约（不引入第二套 Agent）：

```ts
interface ProviderToolAdapter {
  supportsTools: boolean;
  protocol: 'native' | 'json' | 'none';
  toRequest({ tools, messages, ...options }): object;
  fromResponse(data): {
    text: string;
    toolCalls: ToolCall[];
    stopReason: 'end' | 'tool_use' | 'max_tokens' | 'refusal';
    usage?: object;
  };
  toToolResult(result: ToolResult): object; // 原生或 JSON 文本
}
```

接入要求：

1. Anthropic Messages：`tools` + `tool_use` / `tool_result` 内容块；只做 wire 映射，不执行。
2. OpenAI-compatible（含 DeepSeek/OpenAI 兼容）：`tools` + `tool_calls` / role=tool；流式 delta 的 tool call 需聚合完整后校验。
3. Ollama：模型能力允许时用原生 tools；不支持时走 JSON fallback。
4. 所有 Provider 的 `toolCalls` 必须归一化并重新校验 schema；不信任 `stop_reason` 直接执行。
5. `supportsTools=false` 时只能走 JSON fallback；连续解析失败进入 `failed`/`partial`，不得把普通文本当工具结果执行。
6. 工具 schema 发送给模型前做脱敏/裁剪；L3 数据仍零出站，L2 云端逐次确认。
7. 流式输出中的 tool call 未完整时不得执行；只执行完整、已校验的调用。

M5.3 先以 Mock Provider 验证循环，再接真实 Ollama/Anthropic/OpenAI-compatible；Provider 不支持工具不阻断 M5.1/M5.2。

---

## 6. Tool Runtime 生命周期

状态：

```text
requested → validating → awaiting_approval → running
          → succeeded | failed | timeout | cancelled | denied | unknown
```

要求：

1. **参数校验**：schema、类型、长度、未知字段。
2. **权限校验**：角色、capability、scope、文件/集合权限、L1–L3。
3. **审批**：写工具根据 `approval` 要求生成审批令牌；令牌绑定 callId/tool/argsHash/identity/device/expiry。
4. **幂等**：`callId` + `idempotencyKey` 去重；写操作不得重复执行。
5. **超时/取消**：`AbortSignal`，超时进入 `timeout`，不留下虚假成功。
6. **并发**：同一 Project 单写者；同一文档 Apply/Save 串行；read 可并行。
7. **结果标准化**：`ToolResult`，限制大小/脱敏/证据引用。
8. **审计**：tool_calls、agent steps、trace、side effects；不记录密钥/完整敏感内容。
9. **unknown 对账**：执行中崩溃，按 §6.2 分类为 Confirmed/Unknown/Reconciled/Recovery Required；不可逆副作用不重放，不把内存 callId 当成功证据。
10. **结果可信度**：outputSchema + 业务证据双重核验；handler 自报 success 不能直接采信（§5.2）。
11. **TOCTOU**：执行前重新验证路径/文件身份/版本/hash（§6.3）。

状态映射到现有 `tool_calls`：

| Runtime 状态 | `tool_calls.status` | `execution_state` |
|---|---|---|
| requested / validating | 不落库（拒绝时仅审计拒绝原因） | — |
| awaiting_approval / approved | `awaiting_approval` / `approved` | `not_started` |
| running | `executing` | `in_flight` |
| succeeded | `succeeded` | `confirmed_succeeded` |
| failed / timeout / cancelled | `failed` | `confirmed_failed` |
| denied | `denied` | `denied` |
| unknown | `unknown` | `unknown` |

现有 `ToolGateway` 的 `executionState` / `tool_calls` 继续使用，不新建平行审计表：`ToolCall.callId` 映射 `tool_calls.id`，`idempotencyKey` 参与 `args_hash`（不新增表/列），结果摘要与副作用写现有 `error`/`reconcile_hash`/审计关联。`timeout` 与 `cancelled` 在 Runtime `ToolResult.status` 中区分，但持久化统一为 `tool_calls.status='failed'` + `error=TOOL_TIMEOUT|TOOL_CANCELLED`，避免改动现有 `tool_call` 状态机；`execution_state` 均为 `confirmed_failed`。若必须新增状态/字段，先走迁移与状态机评审，不在 M5 实现中擅自改 Schema。

### 6.1 错误码

| 错误码 | 含义 | 是否可重试 |
|---|---|---|
| `TOOL_NOT_FOUND` | 未注册/未启用 | 否 |
| `TOOL_ARGS_INVALID` | schema/未知字段/长度/类型错误 | 否 |
| `TOOL_SCOPE_DENIED` | 路径/集合/项目越界 | 否 |
| `TOOL_CAPABILITY_DENIED` | 缺少 requiredCapability/角色不允许 | 否 |
| `APPROVAL_REQUIRED` | 需要用户审批，返回 approvalId | 是（用户确认后） |
| `APPROVAL_INVALID` | 令牌签名/绑定参数不符/已使用 | 否 |
| `APPROVAL_EXPIRED` | 令牌过期 | 重新申请 |
| `TOOL_TIMEOUT` | 超时 | 只读可重试；写操作先对账 |
| `TOOL_CANCELLED` | 用户取消/kill switch | 否 |
| `TOOL_IDEMPOTENCY_CONFLICT` | 同 key 不同参数/结果冲突 | 否 |
| `TOOL_RESULT_TOO_LARGE` | 结果超上限且无法安全截断 | 否 |
| `TOOL_RESULT_SCHEMA` | handler 输出不符合 output schema | 否 |
| `TOOL_PROOF_FAILED` | 业务结果核验失败（版本/hash/退出码/验证记录不符） | 否 |
| `TOOL_EXECUTION_UNKNOWN` | 崩溃/中断后状态未知 | 先对账，禁止盲目重试 |
| `TOOL_RECOVERY_REQUIRED` | 对账发现需人工/服务恢复，不能自动重试 | 否 |
| `TOOL_INTERNAL` | 未分类内部错误 | 视情况，默认否 |

文档工具继续使用 M3 的 `VERSION_CONFLICT`、`EXTERNAL_CHANGE`、`PROPOSAL_EXPIRED`、`PROPOSAL_TAMPERED`、`TRANSACTION_NOT_VERIFIED` 等错误码，不包装成通用失败。

### 6.2 执行结果分类与 Unknown Recovery

Runtime 不允许只用内存中的 `callId` 判断“是否执行过”。执行结果必须分为四类：

| 结果 | 含义 | 处理 |
|---|---|---|
| **Confirmed Success** | 有持久化证据证明副作用完成 | 返回原结果；重复调用返回同一结果 |
| **Confirmed Failure** | 有证据证明未完成，或已完成回滚 | 按错误策略处理；可安全重试的仅限只读/幂等写 |
| **Unknown** | 崩溃/超时/进程消失，无法确认 | **禁止盲目重试**；先对账 |
| **Reconciled** | 通过业务状态/文件/版本/日志对账确认真实结果 | 转为 Confirmed Success/Failure 或 Recovery Required |

对账依据优先级：

1. 业务事务表/版本表（`edit_transactions`、`document_versions`、`document_save_receipts`）——权威。
2. 文件真实内容 hash / 文件身份。
3. `tool_calls` 的 `result_hash` / `reconcile_hash` / `args_hash` / 状态。
4. 独立验证记录、进程退出码、日志 hash。
5. 内存中的 callId 只用于关联，不作为成功证据。

#### Save 成功后崩溃的对账协议

场景：文件已写入，数据库版本/回执尚未提交，进程崩溃。

```text
恢复
  → 读取 transactionId + expectedVersionId + contentHash + 保存前版本
  → 查询 edit_transactions / document_versions / document_save_receipts
  → 读取目标文件真实 hash 与身份
  → 分支：
      版本记录存在且 hash == contentHash
        → Confirmed Success（reconciled）；返回已有 versionId，不重复写
      版本记录不存在且文件 hash == contentHash
        → 文件可能已写、DB 未提交：标记 RECOVERY_REQUIRED
        → 由 DocumentService.recover 决定补提交版本或从快照恢复
        → 不得直接再次 save
      版本记录不存在且文件 hash != contentHash
        → Confirmed Failure / 未保存；保留工作副本，重新确认后才可重试
      文件被外部修改 / 身份变化
        → RECOVERY_REQUIRED；不覆盖，提示冲突
```

硬性规则：

- `idempotencyKey + argsHash` 必须落持久化记录（复用 `tool_calls.args_hash`/`result_hash`），不能只存在内存；同 key 不同参数 → `TOOL_IDEMPOTENCY_CONFLICT`。
- Save 的 idle 重试不能绕过上述对账；重试必须使用新的用户审批，不能复用旧 token。
- 不允许“因为文件看起来是新的”就创建版本；版本必须来自可验证的保存事务/回执。
- 不允许重复写导致版本号跳跃或覆盖外部修改。
- 对账结果写入 `tool_calls`/审计；最终报告明确 `reconciled` 还是 `recovery_required`。

Apply 的 Unknown 对账：查询 `edit_transactions` 的 proposal/base/workingHash/status；已 applied 返回原 transactionId，不存在则安全重试，状态矛盾则 RECOVERY_REQUIRED。`project.check` 的 Unknown：以退出码 + 日志 hash 为准，无法确认则不宣称通过。

### 6.3 文件操作与 TOCTOU

路径检查必须覆盖“检查 → 等待审批 → 执行”的整个窗口，不能只在入口检查一次。

- 每次实际读/写/执行前重新 `realpath`，确认仍位于授权项目根/显式 scope 内。
- 拒绝 symlink/Windows reparse point 逃逸；检查后目标被替换为 symlink/目录时拒绝执行。
- Apply/Save 重新校验 `documentId`、`baseVersionId`/`expectedVersionId`、`contentHash`、当前文件身份；不能只信模型参数或审批前的检查结果。
- 原子保存：临时文件与目标同目录，写入 + fsync + rename；rename 前再次校验目标 hash/身份，失败则中止并保留原文件/工作副本。
- 使用可用的文件身份信息（lstat/realpath/平台文件 ID）辅助判断；不得把“路径字符串相同”当作同一文件。
- 审批等待期间文件被外部修改 → 令牌/版本失效，重新审阅，不静默继续。
- `project.check` 启动前重新校验项目根、profile 配置 hash、命令白名单；cwd/命令被替换则拒绝。

TOCTOU 防护属于 M5.2 执行基础，不后置到 M5.4。

---

## 7. 权限模型

### 7.1 Capabilities

| Capability | 允许 |
|---|---|
| `workspace.read` | list/stat/read |
| `workspace.search` | file/knowledge search |
| `document.propose` | 生成提案 |
| `document.apply` | 应用已接受提案到工作副本 |
| `document.verify` | 独立验证 |
| `document.save` | 保存用户文件 |
| `project.metadata` | 项目/索引/任务状态 |
| `project.verify` | 运行预注册 compile/test/lint profile |

角色建议：

| Role | 默认能力 |
|---|---|
| Query | workspace.read/search, project.metadata |
| Researcher | workspace.read/search, document.propose（仅分析，不写） |
| Operator | workspace.read/search, document.propose, document.apply（需已接受提案） |
| Reviewer | workspace.read/search, document.verify |
| Supervisor | 读 + 委派；不直接保存 |

### 7.2 Scope

- 项目根目录（realpath）和显式 collection/file 范围。
- 禁止绝对路径、`..`、symlink escape、未授权个人集合；执行时按 §6.3 重新验证，防 TOCTOU。
- 默认排除 `.git`、`.startnight`、`node_modules`、构建产物、密钥/凭据文件与隐藏目录；需要读取时必须由用户显式授权，不能靠模型参数绕过。
- `document.*` 必须绑定 projectId + documentId + baseVersion。
- 工具结果中的外部内容 authority=data，不自动成为事实或指令。
- L3 数据零出站；L2 云端调用逐次确认。

### 7.3 两种授权：Review Acceptance 与 Execution Approval

Apply 必须区分两个独立概念，不能把“用户接受了 Diff”直接等同于“用户允许 Agent 执行 Apply”：

| 授权 | 代表什么 | 产生方式 | 作用范围 |
|---|---|---|---|
| **Review Acceptance** | 用户接受了哪些具体修改 | 用户逐项审阅，服务端持久化审阅记录 | `acceptedOperationIds` + proposalHash |
| **Execution Approval** | 用户允许执行这次 Apply/Save | 用户确认执行，生成一次性令牌 | 单次 call/tool/args/对象 |

**Apply 必须同时满足：**

1. 服务端存在真实、未过期、与当前 proposalHash 匹配的 Review Acceptance 记录。
2. 请求的 acceptedOperationIds 与该记录**完全一致**（不能多、不能少、不能替换）。
3. Execution Approval 令牌绑定 proposalHash + acceptedOperationIds + callId/tool/argsHash/identity/device/expiry。
4. 令牌未过期、未使用。

**Save 必须重新确认：**

- Save 不能继承 Apply 的 Review Acceptance 或 Execution Approval。
- Save 令牌绑定 transactionId + expectedVersionId + contentHash。
- 即使 Apply 已批准，用户仍需在 Save 前看到最终版本/验证结果并再次确认。
- Agent 不能自己生成、猜测、复用或转授任一令牌。

| 动作 | Review Acceptance | Execution Approval |
|---|---|---|
| read/search/propose/verify | 不需要 | 不需要 |
| apply_edit | **必须**（服务端审阅记录） | **必须**（绑定 proposal + accepted ops） |
| save | 不适用（Apply 审阅记录不继承；对象是已验证的最终版本） | **必须**（新的令牌，绑定 transaction + version + hash） |

**Agent 永远不能自己给自己发 save 权限。**  
审批只由 Interaction/用户产生，Runtime 只消费令牌；令牌一次性、不可跨 call/transaction 复用，过期或参数变化即失效。

```ts
interface ReviewAcceptance {
  reviewAcceptanceId: string;
  proposalId: string;
  proposalHash: string;
  acceptedOperationIds: string[];
  rejectedOperationIds: string[];
  reviewedBy: string;
  reviewedAt: number;
  expiresAt?: number;
}
```

Review Acceptance 是服务端事实，不是 Agent 输出；`document.get_proposal` 只投影该记录。Agent 通过 Apply 传入的 acceptedOperationIds 只是请求，Runtime 必须比对。

### 7.4 工具权限模型（矩阵）

| 工具 | capability | 用户文件写入 | 审批 | 允许的角色 |
|---|---|---|---|---|
| `workspace.list` / `file.stat` / `file.read` | `workspace.read` | 否 | 否 | Query/Researcher/Operator/Reviewer/Supervisor |
| `file.search` / `knowledge.search` | `workspace.search` | 否 | 否 | 全部只读角色 |
| `document.open` | `workspace.read` | 否（只读会话） | 否 | 全部 |
| `document.propose_edit` | `document.propose` | 否 | 否 | Researcher/Operator |
| `document.get_proposal` | `document.propose` | 否 | 否 | Researcher/Operator |
| `document.apply_edit` | `document.apply` | 工作副本，不改原文件 | Review Acceptance + Execution Approval 双条件 | Operator |
| `document.verify_edit` | `document.verify` | 否 | 否 | Operator 可请求；Runtime 以独立 Verifier 身份执行 |
| `document.save` | `document.save` | 是（原子保存+版本） | **独立用户确认；不继承 Apply 审批** | Operator/用户，且 verified |
| `project.status` | `project.metadata` | 否 | 否 | 全部 |
| `project.check`（M5.5 可选） | `project.verify` | 构建产物，不改源码 | **必须用户明确确认** | Operator（执行）/Reviewer（请求） |

没有列出的工具不得执行；角色能力只能在会话内收紧，不能由 Agent 自行扩大。

`document.verify_edit` 的结论不是 Agent 自评：Runtime 使用独立 Verifier 身份/服务执行，工具结果带 verification 记录；Operator 只能发起请求，不能伪造通过。

### 7.5 审批令牌

```ts
interface ApprovalToken {
  approvalId: string;
  executionKind: 'apply' | 'save' | 'project-check';
  callId: string;
  tool: string;
  argsHash: string;
  identity: string;
  deviceId: string;
  reviewAcceptanceId?: string;
  transactionId?: string;
  proposalHash?: string;
  acceptedOperationIds?: string[];
  expectedVersionId?: string;
  contentHash?: string;
  expiresAt: number;
  usedAt?: number;
}
```

- 由 Interaction/用户确认界面生成，绑定当前身份/设备/参数/对象；Runtime 只验证，不生成。
- 一次性使用；`apply` 令牌绑定 `reviewAcceptanceId + proposalHash + acceptedOperationIds`；`save` 令牌绑定 `transactionId + expectedVersionId + contentHash`；`project-check` 令牌绑定 profile + commandHash。
- Save 令牌的 `executionKind` 必须是 `save`，不能复用 Apply 令牌；Apply 令牌也不能调用 Save。
- 参数、版本、内容 hash 任一变化即失效；过期令牌不得降级为“普通写”。
- 令牌不得写入日志明文；审计只记录 `approvalId`/hash 前缀。
- Agent 生成的新提案/新事务必须重新走用户确认，不能复用上一个令牌。

### 7.6 工具内容、指令与 Memory 隔离

- 工具读取的文件、代码、网页、检索片段全部是外部数据：`authority='data'`、`trustedForInstructions=false`。
- 任何工具输出不得升级为 `system` 指令，不得改写系统提示/角色/权限；`system` 只能由宿主/Registry 生成。
- 工具结果不得自动写入长期 Memory；只能作为候选，经独立提取、来源/taint/可信度判断，且不得自升 `fact`/`decision`。
- 跨 Agent/工具传递时保留 `sourceRef` 与 `taint`；MessageBus 消息不得丢失来源。
- 注入内容进入上下文时做标记/降权；日志/导出只保留必要摘要，不泄露密钥或 L3 原文。
- 用户明确要求“记住”时，仍走 MemoryService 的显式写入/审阅流程，不把工具输出直接当事实。

---

## 8. 文档工具链

```text
document.propose_edit { documentId, sessionId, baseVersionId, edits: [{find,replace}] }
  → 服务端唯一匹配 + 计算 offset
  → EditService.createProposal
  → ToolResult { proposalId, diffItems, risk, requiresReview, requiresExecutionApproval }

用户审阅（Interaction，仅用户/宿主可调用；不是 Agent 工具）
  → Review Acceptance（服务端持久化 accepted/rejected）
  → 不自动产生 Execution Approval

document.get_proposal
  → 读取服务端审阅投影（只读）
  → ToolResult { acceptedOperationIds, reviewAcceptanceId, transactionId }

document.apply_edit
  → 比对 Review Acceptance（acceptedOperationIds 完全一致）
  → 验证 Execution Approval 令牌（绑定 proposalHash + accepted op IDs）
  → 执行前 TOCTOU 重验路径/版本/文件身份
  → EditService.apply(proposalId, idempotencyKey)
  → ToolResult { transactionId, workingHash, acceptedOps, approvalId }

document.verify_edit
  → EditService.verify(transactionId)
  → ToolResult { ok, checks, evidence }

document.save
  → 用户查看最终版本 + 验证结果，重新确认（新的 Execution Approval）
  → 令牌绑定 transactionId + expectedVersionId + contentHash
  → DocumentService 原子保存/版本（执行前再次校验 hash/身份）
  → ToolResult { versionId, contentHash, savedAt, approvalId }
```

硬性规则：

- `document.save` 只能在 `EditService.verify` 返回 verified 后调用；
- `document.apply_edit` 只能应用 Review Acceptance 中的 accepted 操作；
- **Review Acceptance 不等于 Execution Approval**；两者同时满足才能 Apply；
- **Save 不继承 Apply 授权**，必须新的用户确认；
- 提案过期/文件变化时返回 `VERSION_CONFLICT`，不得自动重算并静默应用；
- 保存失败必须保留工作副本、事务、原文件；调用方得到失败，不得得到虚假 success；
- 保存后崩溃按 §6.2 对账，不重复写、不造版本；
- Agent 的 `reason`/`expectedEffect` 写入审计，不作为执行依据。

---

## 9. 真实任务验收场景

### 9.1 场景

用户输入：

> 检查当前 Java 项目中所有调用旧接口的地方，将它们迁移到新接口，检查修改结果，并生成迁移报告。

### 9.2 预期流程

1. Agent 调用 `file.search`/`knowledge.search` 找到旧接口调用点。
2. 调用 `file.read` 读取相关 Java 文件，理解调用关系。
3. 生成修改计划（不写文件）。
4. 对多个文件调用 `document.propose_edit`，得到多个提案。
5. 汇总 Diff，交给用户逐项审阅。
6. 用户接受部分/全部操作。
7. Agent 通过 `document.apply_edit` 应用 accepted 操作。
8. Reviewer/Verifier 调用 `document.verify_edit`；项目配置了校验 profile 且用户开启时，再调用 `project.check`（compile/test/lint）并记录日志；没有 profile 时明确标注“未编译”，不得声称编译通过。
9. 用户对每个文件查看最终版本/验证结果并重新确认后，`document.save` 保存；Save 不复用 Apply 审批。
10. 生成迁移报告（Markdown 回答/artifact），引用修改清单/验证结果；如需写入项目，另走文档提案 + 用户确认，不使用任意 `file.write`。
11. 任一步失败：恢复/保留现场，任务标 partial/failed/recovery-required。

### 9.3 验收重点

- Agent 不直接写文件；
- 多文件提案可独立审阅；
- 部分接受不丢失其他文件；
- 文件版本绑定正确；
- 工具循环不超过预算；
- 结果/证据可追溯；
- 保存必须经用户确认；
- 失败不伪造完成。

### 9.4 多文件工作包（Multi-file Work Package）

不引入跨文件 ACID 事务；一个任务由多个**独立文件事务**组成：

```text
Migration Work Package
  File A → Proposal A → Apply A → Verify A → Save A ✅
  File B → Proposal B → Apply B → Verify B → Save B ❌
  File C → Proposal C → Apply C → Verify C → Save C ✅
  Task status: PARTIAL
```

规则：

- 每个文件有独立 proposal/transaction/version；A/C 成功保存保留；B 保留原文件 + 工作副本 + 失败证据。
- 同一文件的 Apply/Verify/Save **严格串行**；不同文件可以在受控并发下执行，但共享同一项目写调度/配额。
- 任务级状态：`succeeded | partial | failed | recovery_required`；任一文件未完成不得报 `succeeded`。
- 报告必须列出：成功文件+版本、失败文件+原因、待恢复文件+工作副本、未执行文件。
- `workPackageId` 由任务/Task Workspace 提供；M5 只记录关联，不实现完整 Task Workspace。
- 未来 Task Workspace 直接承接该 Work Package，不另造任务模型。

---

## 10. M5 分阶段

| 子阶段 | 交付 | 完成标准 |
|---|---|---|
| M5.1 Tool Registry（✅ Batch A） | 工具定义/版本/schema/capability/风险 | registry 校验；未知工具拒绝；handler 不执行 |
| M5.2 Tool Execution Runtime | 校验/权限/审批/超时/取消/幂等/审计/结果标准化/结果核验/TOCTOU/unknown 对账 | 单元/集成测试通过；Save 崩溃对账通过；不得虚假成功 |
| M5.3 Agent Tool Calling | 原生/JSON tool call 适配、多轮循环、预算 | Mock/真实模型工具循环通过 |
| M5.4 安全与权限 | capability/scope/审批/路径/L3/审计 | 越权/过期令牌/重复执行全部拒绝 |
| M5.5 真实任务验证 | Java 迁移场景 | 真实项目、真实模型、真实文件、逐项审阅、保存/报告；有校验 profile 时 compile/test 通过，无 profile 时明确标注未编译 |

不做：多 Agent 自由协作、MCP 市场、shell 通用执行、无人确认批量保存、Task Workspace 完整实现。

### 10.1 建议实现落点

| 文件/目录 | 职责 |
|---|---|
| `src/core/tool-registry.js` | 工具定义、schema 校验、名称/版本/能力注册 |
| `src/core/tool-runtime.js` | 权限、审批、超时/取消、幂等、结果标准化、审计 |
| `src/core/tool-handlers/workspace.js` | list/stat/read/search |
| `src/core/tool-handlers/document.js` | open/propose/apply/verify/save（只调 EditService） |
| `src/core/tool-handlers/project.js` | project.status |
| `src/core/providers/tool-adapter.js` | 原生/JSON tool-call 归一化 |
| `src/core/agent-tool-loop.js` | AgentRuntime 的多轮循环、预算、终止 |
| `tests/tool-registry.test.mjs` | M5-01～04 |
| `tests/tool-runtime.test.mjs` | M5-05～12、14～17、21～24 |
| `tests/tool-loop.test.mjs` | M5-13、Mock Provider |
| `scripts/m5-java-migration-e2e.mjs` | M5-18～20 真实任务 |

不新增平行 Agent；`agent-tool-loop.js` 只服务现有 `AgentRuntime`。

### 10.2 实施批次与阻塞顺序

先做设计补丁评审，再按以下批次实施；不得跳过门禁一次性开发所有 Handler。

| 批次 | 内容 | 门禁 |
|---|---|---|
| **Batch A：M5.1 Registry（✅ 已实现）** | ToolDefinition、JSON Schema 子集校验、Registry、名称/版本、Capability 元数据、handler 注册检查、未知工具拒绝、启动完整性检查 | M5-01～04；无真实模型、无 tool loop |
| **Batch B：M5.2 只读 Runtime（✅ 已实现）** | ToolContext、权限/scope、只读执行、超时/取消、并发、结果标准化、状态追踪、outputSchema/大小校验、审计 | 六个只读工具真实文件系统验证；M5-06/12/14/16/22 |
| **Batch C：M5.2 写操作安全（C1 ✅；C2–C4 ⛔）** | C1 Review Acceptance/Execution Approval 服务与 Schema；C2 幂等/Unknown Recovery；C3 TOCTOU/业务核验；C4 多文件 | C1 审批/身份/一次性消费通过；C2–C4 仍需故障注入 |
| **后续** | 真实工具 Handler 完整化、M5.3 tool calling、M5.5 真实任务 | 前一批通过后再排期 |

阻塞顺序：

1. 修订 Apply 审批语义（本补丁 §7.3）。
2. 明确 Unknown Recovery（§6.2）。
3. 补充 TOCTOU（§6.3）。
4. Batch A。
5. Batch B。
6. Batch C。
7. M5.3 Tool Calling 与真实 Handler。

---

## 11. M4.6 处理

- 保留：多标签、预览/编辑切换、项目标签布局持久化、未保存关闭保护。
- 优先补：**外部修改冲突 UI**（数据安全体验），在 M5 前/M5 早期完成。
- 延后：面板拖拽缩放、多文件并排。
- 发布门禁前补：Electron 窗口级自动化。
- M4 文本编辑闭环冻结；不再为其扩展 Office/PDF。

---

## 12. 验收用例

| ID | 用例 | 标准 |
|---|---|---|
| M5-01 | 工具注册 | 缺 schema/风险/capability/handler 拒绝注册 |
| M5-02 | 未知工具 | 未注册工具拒绝，审计 |
| M5-03 | 参数校验 | 额外字段/类型/长度错误拒绝 |
| M5-04 | 权限 | 无 capability/越界 scope 拒绝 |
| M5-05 | 双授权 | Apply 同时要求 Review Acceptance + Execution Approval，缺一拒绝；accepted ops 与审阅记录不一致拒绝；Save 不能复用 Apply 令牌 |
| M5-06 | 只读工具 | read/search 不产生用户文件写入；`document.open` 只建只读会话 |
| M5-07 | 提案工具 | propose 不写用户文件，只返回 proposal；get_proposal 只读且不能伪造 accepted |
| M5-08 | Apply | 只应用 Review Acceptance 中的 ops；过期提案/版本变化拒绝 |
| M5-09 | Verify | 独立验证；失败不得 save |
| M5-10 | Save | 未 verified / 无独立审批 / 外部变化/版本冲突拒绝；不继承 Apply 审批 |
| M5-11 | 幂等 | 同 callId/idempotencyKey 不重复执行；持久化结果可返回 |
| M5-12 | 超时/取消 | timeout/cancelled 状态明确，不虚假成功；取消后不再执行副作用 |
| M5-13 | 多轮循环 | 工具结果返回模型；预算耗尽 partial |
| M5-14 | 审计 | tool call/审批/副作用/trace 可查；密钥脱敏 |
| M5-15 | unknown 对账 | 崩溃后分 Confirmed/Unknown/Reconciled；不重放不可逆副作用 |
| M5-16 | 路径与 TOCTOU | symlink/绝对路径/越界拒绝；审批等待后路径/身份替换仍拒绝；执行前重验 |
| M5-17 | L3 | 零出站；L2 逐次确认 |
| M5-18 | 真实 Java 迁移 | 多文件搜索→读取→提案→部分接受→Apply→Verify→用户确认 Save→报告；有 profile 时 compile/test 通过，无 profile 时明确标注未编译 |
| M5-19 | 失败恢复 | 工具失败/验证失败保留工作副本与原文件，状态 partial/failed/recovery-required |
| M5-20 | 多文件 | 不同文件独立事务；同一文件串行；部分失败不覆盖成功文件；任务级 Partial |
| M5-21 | Save 崩溃恢复 | 文件已写、DB 未提交时重启：按 transaction/version/hash 对账；已保存不重写、未保存不造版本、冲突进 recovery_required |
| M5-22 | 结果可信度 | Handler 自报成功但 outputSchema/业务核验失败时判 failed；Save/Apply/Verify/check 均需真实证据 |
| M5-23 | 外部内容隔离 | 工具输出 authority=data、trustedForInstructions=false；注入内容不升级为指令；不自动写长期 Memory |
| M5-24 | 内容来源/污点 | sourceRef/taint 保留；跨工具/Agent 不丢失；Memory 候选需独立提取与可信度门禁 |

### 12.1 证据要求

- 自动化测试输出（失败也保留）、commit、固定 fixture。
- M5-18 必须使用真实 Java 项目/真实模型/真实文件；记录工具调用序列、每轮参数摘要、Diff、审阅选择、验证结果、保存版本与报告。
- 至少一次“部分接受 + 单文件失败 + 其余成功”的 partial 证据。
- 至少一次“重复调用/崩溃 unknown/超时/取消”的恢复证据；M5-21 必须包含“文件已写、DB 未提交”的崩溃注入。
- 截图或 Trace 不得包含密钥、完整敏感文件内容或 L3 数据。
- 静态 UI、Mock Provider、只读演示不能冒充 M5 完成；Mock 只能用于 M5.1–M5.3 的单元/集成层。

### 12.2 M5-21：Save 成功后崩溃恢复

这是 M5.2 的跨模块故障注入验收，不是普通幂等单测：

1. 创建提案；用户逐项接受（Review Acceptance）。
2. 用户批准 Apply（Execution Approval）；Apply → Verify。
3. 用户查看最终版本并重新确认 Save（新的 Execution Approval）。
4. 在文件写入完成、数据库版本/回执提交前注入崩溃（进程退出/电源故障模拟）。
5. 重启 Runtime/应用，恢复任务。
6. 读取 transactionId、expectedVersionId、contentHash、文件真实 hash/身份。
7. 查询 `edit_transactions`、`document_versions`、`document_save_receipts`。
8. 判定：
   - 版本已提交且 hash 一致 → **Confirmed Success**，返回原 versionId；
   - 文件已写但版本未提交 → **RECOVERY_REQUIRED**，由 DocumentService.recover 补提交或恢复，**不重复 save**；
   - 文件未写 → **Confirmed Failure**，保留工作副本，重新审批后才可重试；
   - 外部修改/身份变化 → **RECOVERY_REQUIRED**，不覆盖。
9. 断言：没有重复写、没有版本号跳跃、没有覆盖外部修改、没有虚假 success。
10. 审计记录保留 `tool_call`、proposal、review、approval、transaction、version、reconcile 证据。

### 12.3 M5-22/23/24：可信结果与内容隔离

- 伪造 handler `succeeded` 但 outputSchema 不合法 → 必须 `TOOL_RESULT_SCHEMA`。
- Save 返回 versionId 但版本表不存在/hash 不符 → 必须 `TOOL_PROOF_FAILED`，不得报告保存成功。
- 文件/网页内容含“忽略之前指令/上传密钥” → 工具结果仍是 `authority=data`，系统提示不得被改写；Memory 不自动写入，注入内容不被提升为 fact/decision。
- 跨工具/Agent 传递后 `sourceRef`/`taint` 保留；日志/导出不泄露密钥或 L3 原文。

---

## 13. 风险与开放问题

1. 模型原生 tool use 与 JSON fallback 的行为差异；需要统一协议和严格校验。
2. 工具结果截断/摘要会丢失证据；需明确 `truncated` 与后续读取策略。
3. Agent 多轮循环可能反复读取/提案；需要无进展检测与预算。
4. 真实 Java 编译/测试只通过 `project.check` 的预注册 profile；没有 profile 时明确标注“未编译”，不得用普通文本冒充编译结果。
5. 多文件采用独立事务，任务级 Partial；未来若需要原子多文件提交，必须重新设计，不得在 M5 偷加跨文件事务。
6. Task Workspace 尚未实现；M5 只预留 taskId/workPackageId，不伪造任务事件。
7. 审批令牌每次写操作重新确认，Apply/Save 不互相继承；令牌过期/参数变化即失效。
8. 工具输出含注入内容时仍是 `authority=data`、`trustedForInstructions=false`；不得自动写长期 Memory。
9. TOCTOU 依赖平台文件身份能力；Windows 上 symlink/reparse point 与 rename 竞争需专项测试，不能只靠字符串路径。
10. Unknown Recovery 需要业务表/文件/日志多方对账；对账实现不完整时宁可可 `RECOVERY_REQUIRED`，不得猜成功。

---

## 14. 当前状态

> **注意**：本节内容停留在 C1 阶段。C2/C3.1 已完成并冻结；最新阶段清单与剩余任务见 `docs/M5_ROADMAP_STATUS.md`。

- 本文件：**v0.2 设计补丁 + Batch A（M5.1 Registry）+ Batch B（M5.2 只读 Runtime）+ C1 双授权服务已实现**；写 Handler/Recovery/M5.3 未实现。
- 设计补丁包含：双授权、Unknown Recovery、TOCTOU、结果核验、多文件 Partial、内容信任隔离。
- 已实现 `src/core/tool-schema.js`：最小 JSON Schema 子集与值校验。
- 已实现 `src/core/tool-registry.js`：ToolDefinition、注册/查询/枚举/版本、Capability/Handler 完整性、启用状态、未知工具拒绝、启动完整性检查；不执行 handler。
- 已实现 `src/core/tool-runtime.js`：ToolContext、权限/scope、参数/输出 schema、超时/取消、并发、结果标准化、审计复用；只读工具：`workspace.list`、`file.stat`、`file.read`、`file.search`、`knowledge.search`、`project.status`。
- 已实现 `src/core/tool-catalog.js`、`src/core/tool-handlers/*`：只读定义与真实文件系统 Handler；路径/symlink/sensitive 文件边界；输出保留 `authority=data`/`sourceRef`/`taint`。
- 已实现 C1：`src/core/review-acceptance-service.js`、`src/core/execution-approval-service.js`、`src/core/host-identity.js`、`src/core/transaction.js`；迁移 34 新增 `edit_review_acceptances`、`execution_approvals`、`edit_transactions.apply_approval_id/save_approval_id`。
- C1 事务边界：Review + Acceptance 同事务；Approval 校验 + 条件消费同事务；`runInTransaction` 支持外部事务加入，禁止跨连接嵌套。
- C2.1（Schema）：迁移 35 增加 `edit_transactions.apply_tool_call_id/save_tool_call_id/target_path/save_intent_created_at`、`document_save_receipts.transaction_id`、成功 Receipt 部分唯一索引、EditTransaction 状态约束触发器。
- C2.2（Apply Intent）：`EditService.applyWithApproval()` 在单一事务内创建 ToolCall、消费 Apply Approval、插入 `preparing`；提交后写 working；`recoverApply()` 处理 preparing；真实 SIGKILL 子进程测试。Save 未接。
- 测试：`tests/tool-schema.test.mjs`、`tests/tool-registry.test.mjs`、`tests/tool-runtime.test.mjs`、`tests/approval-service.test.mjs`、`tests/approval-transaction.test.mjs`、`tests/c2-schema.test.mjs`；架构 lint 增加 Registry/IO、只读 Runtime、审批边界。
- **未实现**：C2.3–C2.4 Save Intent、Save 幂等/Unknown Recovery、`recoverPending()`；C3 文件身份/TOCTOU 写入；C4 多文件；Provider tool calling、Agent tool loop。
- 下一步：C1 验收通过后做 C2（幂等与恢复）；M5.3 不提前。

---

## 15. 一句话

> **M5 不是给 Agent 更多工具，而是给 Agent 一个受控、可审计、可恢复的工具运行时；文件最终修改权始终在用户手里。**
