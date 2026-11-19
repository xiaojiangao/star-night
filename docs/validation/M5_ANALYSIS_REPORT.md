# M5 真实项目分析能力交付报告

> 日期：2026-11-20
> 状态：**真实端到端运行成功，待产品验收**
> 范围：单 Agent、只读、DeepSeek、真实源码与设计文档
> 不包含：写工具、多 Agent、Provider 全兼容、长上下文压力测试

## 1. 用户现在能实际做什么

在 StartNight 中打开一个真实项目，提出一个技术分析问题，系统会：

- 自主检索多个源码与设计文档；
- 交叉整理证据；
- 给出结构化结论；
- 为每项判断附文件与行号引用；
- 明确指出证据不足或无法确认的部分，而不是猜测。

## 2. 本次真实运行

| 项 | 值 |
|---|---|
| 项目 | `C:\p2-evidence\m5-analysis-project`（14 个真实源码/设计文件） |
| 问题 | 分析这个项目当前 AgentRuntime 的执行链路：从 `/api/ask` 进入后，API、AgentRuntime、Runtime、Provider、Verifier 之间如何协作？指出已实现的能力和仍未实现的部分，并为每项判断给出文件引用。 |
| Provider / Model | `deepseek` / `deepseek-chat` |
| 实际 HTTP 请求 | 1 次（`/api/ask/stream`，SSE） |
| `runId` | `0a152726-3b0b-4ed8-975f-f19fcdc4fa26` |
| `agentRunId` | `7249136e-6fe4-4903-a6f1-729b445d4c4b` |
| UI 耗时 | 8.9s（驱动端到端 9.28s） |
| Usage | input 9762 / output 1598 tokens |
| 回答长度 | 4878 字符 |
| 证据 | 20 条 |
| 引用 | 14 条，全部 supported |
| Verifier | `verified` |
| Memory | 本次未注入 |
| Trace | retrieve → prompt → generate → verify |

## 3. 回答覆盖的内容

执行链路：

```text
POST /api/ask → handleAsk
POST /api/ask/stream → handleAskStream
→ routeFor + ModelRouter.create(route) 选择 Provider/Model
→ AgentRuntime
→ runtime.js ask()
→ verifier.js 判断 verified / partial / failed
```

引用来源包括：

```text
src/server.js:4162-4209
src/server.js:1058-1105
src/core/model-router.js:1-41
src/core/provider.js:381-403
src/core/agent-runtime.js:1-57
src/core/agent-runtime.js:104-157
src/core/runtime.js:289-346
src/core/runtime.js:686-736
src/core/verifier.js:240-289
src/core/verifier.js:1-39
docs/TECH_DESIGN.md:2666-2685
README.md:149-165
docs/TECH_DESIGN.md:2739-2775
docs/M5_AGENT_TOOL_RUNTIME_DESIGN.md:1337-1345
```

明确指出的已实现能力：

- API 路由、ModelRouter、AgentRuntime、runtime.ask、Verifier；
- Tool Registry、只读 Tool Runtime、C1 双授权、C2.2 Apply Intent；
- Trace、Memory、MessageBus、Interaction 等内核能力。

明确指出的未实现/证据不足：

- `handleAsk` 内部到 `AgentRuntime.ask()` 的具体连接点未在检索证据中出现；
- Verifier 在运行链路中的具体调用位置未在证据中出现；
- Apply/Save Handler、Unknown Recovery、TOCTOU、多文件 PARTIAL、Agent tool-calling 循环等仍未实现；
- 对无法确认的部分明确标注“证据不足”，没有编造。

## 4. 本次发现并修复的三个断点

### 4.1 意图路由误判

问题：`PROVIDER_PATTERN` 把“分析这个项目当前 AgentRuntime … Provider …”误判为“当前 Provider 是什么”，直接走 runtime-metadata，完全不检索。

修复：

- 收紧 `PROVIDER_PATTERN`，只匹配真正的“当前使用哪个 Provider / Provider 是什么”问法；
- 增加回归断言：技术分析问题必须归类为 `knowledge`。

### 4.2 分析问题检索范围不足

问题：默认检索上限 8 未召回 `src/server.js` 的 `/api/ask` 路由与 `verifier.js`。

修复：

- 对包含“分析 / 链路 / 架构 / 协作 / 执行流程 / 已实现 / 未实现”等问题使用检索上限 20；
- 普通问题仍保持 8。

### 4.3 上下文预算截断后段证据

问题：ContextManager 默认 10k 字符，20 条证据中靠后的 `src/server.js` / `verifier.js` 被截掉，模型仍看不到关键代码。

修复：

- 默认证据预算从 10k 提升到 32k；
- 普通问题实际证据量未明显增加，分析问题可完整带上关键代码。

## 5. 验证

```text
npm test:          636/636 PASS
npm run test:docs: 21/21 PASS
npm run arch:lint: PASS
```

真实运行证据：

```text
C:\p2-evidence\m5-analysis-run-20261119T155431Z\
  m5-result.png
  m5-trace.png
  M5_RESULT.json
```

## 6. 边界

本次证明：

- 单 Agent 可以在真实源码和设计文档上完成多文件检索与证据整合；
- 回答能给出可追溯的引用、已实现/未实现判断和不确定性说明。

不表示：

- 所有技术问题都能完整覆盖；本次仍有两个链路连接点未在证据中找到；
- 写工具、多 Agent、办公自动化已可用；
- Provider 全面兼容或生产稳定性已验证。

## 7. 一句话

**StartNight 已经能对一个真实项目做源码级分析：检索多个文件、给出执行链路、引用具体代码行，并明确区分已实现、未实现和证据不足。**

> 后续：本报告留下的两个证据不足点，已由 `M5_CODE_RELATIONS_REPORT.md` 中的代码符号与调用关系检索补齐。
