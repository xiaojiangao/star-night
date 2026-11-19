# M5 代码符号与调用关系证据交付报告

> 日期：2026-11-20
> 状态：**真实端到端运行成功，待产品验收**
> 范围：单 Agent、只读、DeepSeek、真实源码
> 不包含：多 Agent、代码知识图谱、动态执行追踪、写工具

## 1. 用户现在能实际做什么

在 StartNight 中打开一个代码项目，提出“谁调用了谁”的问题，系统现在可以：

- 找到函数/方法/类的定义位置与行号；
- 找到真实调用点，并给出调用者、被调用者、接收者、参数和行号；
- 沿着 import 关系跨文件追踪，例如从 `server.js` 的 `createAgentRuntime` 追到 `agent-runtime.js` 的 `AgentRuntime.run`；
- 区分生产代码、测试代码和设计文档；
- 在 UI 证据包中显示“代码关系”标签与关系摘要，而不是只给一段源码；
- 对证据不足的环节继续明确回答“未找到”，不补全。

## 2. 实现方式（轻量，不扩架构）

### 2.1 索引期：三张小表

新增 schema 50：

```text
code_symbols  定义：name / kind / owner / line / end_line / params / returns / source_kind
code_calls    调用：caller / callee / receiver / receiver_type / args / line / source_kind
code_imports  导入：local_name / imported_name / module_path / line
```

索引代码文件时，用轻量扫描器提取：

- `function` 声明、`const f = (...) =>`、`const f = function (...) {}`；
- class 与 class 方法（含 `async`、`static`、`get`/`set`、TypeScript 返回类型）；
- 成员调用 `agent.run(...)` 与普通调用 `ask(...)`；
- 字符串/注释先做等长遮蔽，行号不会因模板字符串而漂移；
- 路由字面量（如 `/api/ask`）作为 `route` 符号；
- import / require 关系。

没有引入 AST 依赖、新 Agent 或独立代码图谱；关系随文件索引一起重建，文件更新后旧符号自动删除。

### 2.2 查询期：符号扩展 + 一跳关系

从问题中提取代码标识符与路由字面量，然后：

1. 精确或后缀匹配符号：`AgentRuntime` 同时命中 `AgentRuntime` 和 `createAgentRuntime`；
2. 匹配模块名：`verifier` 命中 `verifier.js`，再通过 import 找到 `verifyAnswer`；
3. 检索定义、调用点、调用者与被调用者；
4. 把结果作为证据行合并进原有 BM25/向量排序，代码关系证据优先展示；
5. 对关系摘要再做一次提示注入扫描，命中则降权并打标。

### 2.3 提示词与 UI

证据行会多出一段静态关系摘要，例如：

```text
代码关系（静态提取，来源：生产代码）：
定义 handleAsk（函数，参数 url, req, res, context）第 964 行；
handleAsk 调用 createAgentRuntime（第 1044 行，参数 {...}）；
handleAsk 调用 agent.run（第 1054 行，参数 {...}）；
被 route 调用（第 4187 行，参数 url, req, res, context）
```

UI 证据包对这类条目显示“代码关系”标签、关系摘要，以及“测试代码 / 设计文档”来源标签。

## 3. 真实运行

### 3.1 运行环境

| 项 | 值 |
|---|---|
| 项目 | `C:\p2-evidence\m5-code-relations-project`（14 个真实源码/设计文件） |
| 索引 | 14 文件，384 chunks，`code_symbols` 396 / `code_calls` 2417 / `code_imports` 119 |
| 模型 | `deepseek-chat` |
| 请求 | 1 次 `/api/ask/stream`（SSE） |

### 3.2 问题

```text
从 /api/ask 进入后，handleAsk 如何调用 AgentRuntime？Runtime 执行结束后 Verifier 在哪里被调用？
请给出函数定义位置、调用位置、传入参数和返回值，并区分生产代码、测试代码和设计文档。
```

### 3.3 结果

| 项 | 值 |
|---|---|
| `runId` | `6ff93958-5f9f-474b-b8cf-96f032ebc053` |
| `agentRunId` | `f529cd55-3dbd-4785-8e01-3e36c85aede2` |
| 耗时 | 8.5s |
| Usage | input 10340 / output 1444 |
| 回答长度 | 4542 字符 |
| 证据 | 20 条，其中代码关系 14 条 |
| 引用 | 16 条，全部 supported |
| Verifier | `verified` |

### 3.4 模型实际给出的链路

```text
POST /api/ask
  → route 在 4187 行调用 handleAsk(url, req, res, context)
  → handleAsk 在 1044 行调用 createAgentRuntime({...})
  → 1054 行调用 agent.run({...})
  → AgentRuntime.run 在 226 行调用 ask({...})
  → ask 在 1779 行调用 verifyAnswer({...})
```

关键引用：

```text
src/server.js:4162-4209        路由 /api/ask
src/server.js:916-969          handleAsk 定义
src/server.js:1005-1061        handleAsk → createAgentRuntime / agent.run
src/core/agent-runtime.js:1-57 AgentRuntime 类
src/core/agent-runtime.js:281-329 createAgentRuntime，返回 new AgentRuntime
src/core/agent-runtime.js:188-241 run → ask（第 226 行）
src/core/runtime.js:234-292    ask 定义
src/core/runtime.js:1758-1817  ask → verifyAnswer（第 1779 行）
src/core/verifier.js:137-189   verifyAnswer 定义与返回结构
src/core/verifier.js:240-289   verifyAnswer → assessAnswerSupport（第 246 行）
```

回答中明确写出的参数与返回值：

- `createAgentRuntime(options)` 返回 `new AgentRuntime(options)`；
- `agent.run` 参数包含 `question, provider, model, limit, filePath, collections, assumption, systemRules...`；
- `ask` 参数包含 `db, projectId, question, provider, model, limit, systemRules, filePath, collections, scopeLabel, history, knowledge, fileDiscovery...`；
- `verifyAnswer` 参数为 `{ answer, evidence, citations, unresolved, question, target, sourceValidity }`，返回 `status/reasons/citations/supportedCount/dimensions`。

仍然明确标注未找到的部分：

- `handleAsk` 中 `agent.run` 的完整返回值（当前证据片段截断）；
- `AgentRuntime.run` 非工具循环路径的完整返回值；
- 测试代码中的对应调用点（该验证项目未包含测试目录）。

### 3.5 通用性抽查

同一套检索在同一真实项目上还直接命中：

| 问题 | 首要证据 |
|---|---|
| `ToolGateway 在哪里创建？谁调用它？` | `ToolGateway` 类、`createToolGateway` 定义，以及 `server.js` / `knowledge-service.js` 的创建点 |
| `Provider 如何被 ModelRouter 选择？` | `ModelRouter`、`createDefaultRouter`、`createProviderServices` 的调用点，以及 `provider.js` 的 `createProvider` / Provider 类定义 |

说明这不是针对 `handleAsk` / `Verifier` 单独补的特殊规则，而是可复用的符号与调用关系检索。

## 4. 来源区分

每条证据现在都带 `sourceKind`：

| 来源 | 判定 |
|---|---|
| `production` | `src/`、`lib/` 等普通代码 |
| `test` | `tests/`、`__tests__/`、`*.test.*`、`*.spec.*` |
| `design` | `docs/`、README、Markdown/文本 |

真实运行中 14 条代码关系证据全部为 `production`；设计文档证据标为 `design`；单元测试覆盖了 `test` 来源。测试调用点不会伪装成生产实现。

## 5. 这次实际修掉的两个断点

1. **公开层白名单丢字段**：`publicEvidence()` 只保留旧字段，导致检索层已经拿到的 `evidenceType/relations/relationSummary` 在 API/UI 消失。已补齐并加回归测试。
2. **每文件证据上限截断关键调用**：`runtime.js` 同时有 `ask` 定义、`ask → assessAnswerSupport`、`ask → verifyAnswer` 等多个关键片段，旧的每文件 3 条上限把真正的 Verifier 调用点截掉。代码关系问题现在允许每文件 5 条，并在关系摘要中优先展示与问题符号相关的调用，而不是 `readJson` 这类无关工具调用。

## 6. 验证

```text
npm test:          642/642 PASS
npm run test:docs: 21/21 PASS
npm run arch:lint: PASS
```

新增测试：`tests/code-relations.test.mjs`

- 定义、调用、参数、导入、路由的行号提取；
- 跨文件 `handleAsk → AgentRuntime`、`ask → verifyAnswer` 检索；
- 生产/测试来源区分；
- Agent 公开证据保留关系字段；
- 重索引后旧符号不残留；
- 关系摘要中的指令性文本被标记。

真实运行证据：

```text
C:\p2-evidence\m5-code-relations-run-20261119T161913Z\
  M5_RESULT.json
  m5-result.png
  m5-trace.png
  m5-driver.mjs
  app.log / app2.log / app3.log
```

本次验证共发起 3 次真实 DeepSeek 请求：前两次分别暴露了公开层字段丢失和每文件上限截断，修复后第 3 次通过。

## 7. 边界

本次证明：

- 静态代码关系可以作为一等证据进入检索、提示词、引用核验和 UI；
- 能回答“谁调用谁、在哪一行、传了什么、返回什么”中的大部分问题；
- 能区分生产代码、测试代码与设计文档；
- 找不到时仍然明确说“未找到”。

不表示：

- 已覆盖动态调用、反射、字符串拼接调用、`apply`/`call`、事件总线等间接关系；
- 已做完整类型推断或跨语言调用解析；
- 已构建代码知识图谱；
- 已支持写操作或多 Agent。

## 8. 一句话

**StartNight 现在能把源码里的定义与调用关系变成可引用、可核验的证据：从路由到 handler、从 handler 到 Runtime、从 Runtime 到 Verifier，都能给出行号、参数和来源类型，并在证据不足时保留“未找到”。**

> 后续：同一套关系表已用于 Provider 变更影响分析，见 `M5_IMPACT_ANALYSIS_REPORT.md`。
