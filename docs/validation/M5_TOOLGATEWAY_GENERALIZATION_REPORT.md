# M5 ToolGateway 跨目标泛化验证报告

> 日期：2026-11-20
> 状态：**PASS（静态影响分析范围）**
> 目标：验证 M5 代码关系与影响分析不是只对 Provider 有效，而能泛化到 ToolGateway
> 不包含：运行时调用证明、真实 Provider 请求、写操作

## 1. 验证问题

```text
如果修改 ToolGateway 的工具注册、调用分发或执行接口，会影响哪些模块、
AgentRuntime 路径和用户入口？哪些影响已经确认，哪些只是静态推断？
哪些权限与审批边界可能受到影响？
```

## 2. 验证环境

- 项目：StartNight 真实源码子集
- 文件：113 个
- chunks：986
- 索引来源：`src/core/**` + `src/server.js`
- 分析方式：静态代码关系与影响分析
- 未连接 Provider，未发起网络请求

命令与证据：

```text
C:\p2-evidence\m5_toolgateway_generalization\run-toolgateway-impact.mjs
C:\p2-evidence\m5_toolgateway_generalization\M5_TOOLGATEWAY_IMPACT.json
```

证据哈希：

```text
67f7ae08320731e97473e424735d4ff90b81fb56f12c75ab58e6a7f544baa5f2  M5_TOOLGATEWAY_IMPACT.json
d095b242e87250d2eddcaa48d7693dd2a85a011950b30cac572fe56717bb38d6  run-toolgateway-impact.mjs
```

## 3. 目标解析

```text
target.file: src/core/tool-gateway.js
target.name: createToolGateway
target.kind: symbol
target.sourceKind: production
```

## 4. 结果

```text
directProduction:   91
  confirmed:        19
  possible:         72
indirectProduction: 16
features:            7
risks:               3
blindSpots:          6
```

### 4.1 直接依赖（confirmed）

| 文件 | 行 | 调用者 | 被调用 | 类型 |
|---|---:|---|---|---|
| `src/core/document-tool-runtime.js` | 77 | `createDocumentToolRuntime` | `createToolGateway` | call |
| `src/core/knowledge-service.js` | 245 | `KnowledgeService.readDocument` | `createToolGateway` | call |
| `src/core/project-execution-services.js` | 76 | `ProjectExecutionServicesRegistry._create` | `createToolGateway` | call |
| `src/core/tool-runtime.js` | 211 | module | `createToolGateway` | call |
| `src/core/tool-runtime.js` | 358 | `ToolRuntime.execute` | `resolveWorkspacePath` | call |
| `src/core/tool-handlers/workspace.js` | 39/105/155/223 | workspace handlers | `resolveWorkspacePath` | call |
| `src/server.js` | 1024 | `handleAsk` | `createToolGateway` | call |
| `src/server.js` | 1137 | `handleAskStream` | `createToolGateway` | call |
| `src/server.js` | 1577 | `handleObservability` | `executionState` | call |
| `src/server.js` | 2132 | `handleKill` | `createToolGateway` | call |
| `src/server.js` | 2137 | `handleKill` | `revokeApprovals` | instance |
| `src/server.js` | 2912 | `handleAgentRun` | `createToolGateway` | call |
| `src/server.js` | 3761 | `handleFile` | `createToolGateway` | call |
| `src/server.js` | 3827 | `handleTools` | `createToolGateway` | call |
| `src/server.js` | 3834/3835 | `handleTools` | `listTools` / `listCalls` | instance |

### 4.2 间接依赖

关键路径：

```text
AgentRuntime.run
  → runToolLoop                         src/core/agent-runtime.js:133

AgentToolService._approveInternal
  → executeResumedToolCall              src/core/agent-tool-service.js:441

route
  → handleAsk                           src/server.js:4201
```

其余间接边包括：

- `handleAsk` / `handleAskStream` → `assertQuoteFresh`
- `ProjectExecutionServicesRegistry._create` → `createDocumentToolRuntime`
- `KnowledgeService.readDocument` → `readFile`
- `runToolLoop` → `execute`
- `createAgentToolLoop` → `runToolLoop`
- `createResumedToolExecutor` → `executeResumedToolCall`

### 4.3 用户入口

静态关联到 7 个 API：

```text
/api/ask
/api/ask/stream
/api/observability
/api/kill
/api/agents/run
/api/file
/api/tools
```

### 4.4 风险分级

| 风险 | 等级 | 依据 |
|---|---|---|
| 导出符号契约 | high | 外部直接引用 `createToolGateway`、`executionState`、`resolveWorkspacePath`、实例方法等 |
| 异常行为 | medium | `tool-gateway.js` 内静态命中 83 处异常构造 |
| 用户入口可达性 | high | 19 个 confirmed 直接边静态可达 7 个用户入口 |

## 5. 权限与审批边界：实际代码位置

这里不能因为“经过 ToolGateway”就推断审批一定生效。实际存在两条不同路径。

### 5.1 ToolGateway 自身执行路径

`ToolGateway.execute` 内部完成：

```text
白名单检查                  src/core/tool-gateway.js:338-346
policyEngine 决策           src/core/tool-gateway.js:362
deny 拒绝                   src/core/tool-gateway.js:374-381
ask 触发审批                src/core/tool-gateway.js:384-395
所有权 fencing              src/core/tool-gateway.js:397-412
createApproval              src/core/tool-gateway.js:568-598
approve 校验 token/绑定     src/core/tool-gateway.js:601-618
_assertBinding              src/core/tool-gateway.js:796-805
_consumeApproval            src/core/tool-gateway.js:807-824
```

这条路径的审批结论来自 `policyEngine.evaluate`，不是模块名称推断。

### 5.2 ToolRuntime（M5 工具循环）路径

`ToolRuntime.execute` 自己完成：

```text
参数 schema 校验             src/core/tool-runtime.js:319-329
requiredCapabilities 检查    src/core/tool-runtime.js:331-342
scope 检查                   src/core/tool-runtime.js:344-353
路径检查                     src/core/tool-runtime.js:355-369
approvalGate                 src/core/tool-runtime.js:371-394
_approvalFor                 src/core/tool-runtime.js:648-690
```

关键区别：

```text
ToolRuntime 默认创建的 gateway 只用于审计桥接：
allowedTools: [],
allowWrite: false,
allowNetwork: false
src/core/tool-runtime.js:211-218
```

因此：

- `ToolRuntime` 的审批决策在 `ToolRuntime._approvalFor` / `approvalGate`，不在 ToolGateway。
- ToolGateway 在 ToolRuntime 路径中是 `beginCall` / `finishCall` / `denyCall` 的审计记录桥。
- 修改 ToolGateway 的审计接口会影响 ToolRuntime 的调用记录与拒绝记录，但不能据此声称 ToolRuntime 的审批被绕过或自动通过。

### 5.3 Agent 审批恢复路径

```text
agent-tool-loop: 未暴露工具 → toolRuntime.deny   src/core/agent-tool-loop.js:359
agent-tool-loop: 已暴露工具 → toolRuntime.execute src/core/agent-tool-loop.js:365
AgentToolService._approveInternal → executeResumedToolCall
                                                 src/core/agent-tool-service.js:441
```

这些位置是 Agent 工具调用与审批恢复的真实入口，不是仅凭“经过 ToolGateway”推测。

## 6. confirmed / possible / unknown

### confirmed

- 真实 import；
- 直接函数调用；
- 由工厂创建实例后的方法调用；
- 与 handler 调用行相邻的路由字面量。

### possible

- 未直接导入目标模块的同名调用；
- 接收者类型无法静态推断的实例方法；
- 间接 BFS 得到的调用链；
- 路由与 handler 的静态相邻关系。

本次 72 条 possible 中包含内部辅助函数同名噪声，例如 `sha256`、`readFile`、`approve`、`deny`。这些没有被当作 confirmed 权限结论。

### unknown

- 动态调用 `obj[name]()`、`apply/call`；
- 反射与依赖注入容器；
- 字符串拼接模块路径；
- 事件总线/消息订阅；
- 同名函数来自其他模块；
- 运行时实际执行是否经过某条审批路径。

## 7. 本次发现并修复的两个真实断点

### 7.1 多行 import 被漏掉

`extractImports` 原来只解析单行 import。真实代码中：

```js
import {
  ToolDeniedError,
  ToolError,
  createToolGateway,
  executionState,
} from './core/tool-gateway.js';
```

导致 `server.js` 对 ToolGateway 的依赖缺失，用户入口无法关联。

修复：合并跨行 import 语句后再解析。

### 7.2 正则字面量中的引号/反引号破坏遮蔽

`defaultAskLimit` 中存在：

```js
/(?:`[^`]+`|...|会影响|...)/.test(text)
```

旧 `maskSource` 把正则中的反引号当成模板字符串起点，遮蔽了后续大段代码，导致 `handleAsk`、`handleAskStream` 和大量用户入口没有进入符号/调用表。

修复：识别正则字面量并整体遮蔽，避免其中的引号、反引号、斜杠改变字符串状态。

修复前后：

```text
修复前：features = 0，server.js 只看到 ToolGateway 的 import，没有直接调用
修复后：features = 7，confirmed 直接边 = 19
```

## 8. 验证

新增/调整回归测试：

```text
tests/code-relations.test.mjs
  - 多行 import 保留模块边
  - 含反引号的正则不会吞掉后续函数

tests/impact-analysis.test.mjs
  - fixture 使用多行 import
  - fixture 包含引号正则，验证后续 handler 与路由仍可分析
```

结果：

```text
npm test          646/646 PASS
npm run test:docs  21/21 PASS
npm run arch:lint  PASS
```

## 9. 结论

```text
ToolGateway 跨目标泛化验证：PASS
```

这证明：

- 影响分析不依赖 Provider 专属规则；
- 能找到真实 import、工厂创建、实例调用和用户入口；
- 能区分 confirmed / possible / unknown；
- 能定位真实策略、审批、工具执行位置；
- 能在真实大文件中暴露并修复代码扫描器的泛化缺陷。

不证明：

- 运行时实际调用链；
- 动态调用、反射、事件总线；
- 所有权限边界都已覆盖；
- 真实 Provider 或写操作已验证。

## 10. 下一步

按当前判断，停止继续扩展静态影响分析的功能范围。

下一步应把分析结果转化为：

```text
文件级变更计划
→ 预期差异
→ 影响范围
→ 验证方案
→ 用户决定是否进入写入阶段
```
