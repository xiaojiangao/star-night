# M5 P0 交付报告 — Memory 实际参与任务

> 日期：2026-11-19
> 状态：**真实端到端运行成功，待产品验收**
> 范围：单 Agent、只读、DeepSeek、真实项目记忆
> 不包含：多 Agent、写工具、记忆质量评测

## 1. 用户现在能实际做什么

1. 在桌面应用的“项目记忆”中写入一条结论并启用；
2. 提出一个与记忆相关的任务；
3. DeepSeek 实际使用该记忆；
4. 回答中明确列出“使用了哪些记忆”；
5. UI 显示“记忆 · 本次注入 1 条”和记忆内容；
6. Trace 显示 `memories 1` 与 `memories injected 1 条`。

## 2. 本次真实运行

| 项 | 值 |
|---|---|
| 项目 | `C:\p2-evidence\m5-startnight-project` |
| 问题 | 根据项目记忆，M5 的主要入口和关键模块是什么？请说明你使用了哪些记忆。 |
| Provider / Model | `deepseek` / `deepseek-chat` |
| 实际 HTTP 请求 | 1 次（`/api/ask/stream`，SSE） |
| `runId` | `01c03cd1-4f81-44ab-9424-641d1dda5f86` |
| `agentRunId` | `83e65dc6-6b9e-4432-8ebc-4969d708db99` |
| UI 耗时 | 3.3s（驱动端到端 3.73s） |
| Usage | input 5022 / output 433 tokens |
| 回答长度 | 1069 字符 |
| 引用 / 证据 | 4 / 8 |
| **Memory 注入并使用** | **1 条，fact，scope=project；回答明确采纳** |
| UI 记忆状态 | `记忆 · 本次注入 1 条` |
| Verifier | `verified` |
| 来源有效性 | `valid` |
| 引用完整性 | `valid` |
| Trace | retrieve #0 → prompt #1 → generate #2 → verify #3；`memories 1` |

实际注入并被回答采纳的记忆（结构化结果 `id=1fc7307b-b567-45c8-a45e-95b17948a53a`，回答中标记为“记忆 M1”）：

```text
fact（scope=project）:
M5 项目的主要入口是 src/cli.js 和 src/server.js；
关键模块包括 agent-runtime、memory-service、verifier、trace。
```

回答明确列出：

```text
本次注入并被回答采纳的记忆：
- [记忆 M1]（fact）：M5 项目的主要入口是 src/cli.js 和 src/server.js；
  关键模块包括 agent-runtime、memory-service、verifier、trace。
```

同时，回答对记忆与证据做了区分：记忆中有 `src/server.js` 等结论，但检索证据未完全覆盖时，回答明确说明“当前证据不足”，没有把记忆冒充为文件证据。

## 3. 链路结果

| 环节 | 结果 |
|---|---|
| UI 写入并启用记忆 | PASS（`已保存并启用`） |
| 记忆状态 | active / fact / project |
| 检索是否命中 | PASS（memories = 1） |
| 是否注入模型 | PASS（回答明确引用 [记忆 M1]） |
| UI 是否解释注入内容 | PASS（“记忆 · 本次注入 1 条”+ 记忆内容） |
| Trace 是否记录 | PASS（`memories 1`、`memories injected 1 条`） |
| 真实 DeepSeek 调用 | PASS（1 次 SSE 请求） |
| Verifier | PASS（verified） |
| 写操作 / 工具副作用 | 未执行 |

## 4. 观察到的系统行为

- 项目记忆列表中还存在若干由历史回答自动生成的 `glossary` 记忆，状态为“待确认”；
- 这些待确认记忆没有被注入本次回答；
- 只有用户显式保存并启用的 fact 记忆被实际使用；
- 这说明系统不是“有记忆就默认全用”，而是按状态与相关性选择。

## 5. 验证

本轮未新增产品代码（Memory 检索链路沿用现有实现）；上一轮 UI 变更后的回归基线：

```text
npm test:          636/636 PASS
npm run test:docs: 21/21 PASS
npm run arch:lint: PASS
```

真实运行证据：

```text
C:\p2-evidence\m5-memory-run-20261119T154412Z\
  m5-memory-created.png   # 记忆写入并启用
  m5-result.png           # 回答、引用、证据、记忆 1 条
  m5-trace.png            # Trace：memories 1 / memories injected 1
  M5_RESULT.json          # 结构化结果
```

## 6. 边界

本次只证明：

- 一条显式启用的项目记忆可以在相关任务中被实际检索、注入和展示；
- 回答能够解释使用了哪条记忆；
- 待确认记忆不会被默认注入。

不表示：

- Memory 检索质量、召回率或冲突处理已全面验证；
- 所有任务都会使用记忆；
- 多项目、多会话 Memory 隔离已全面验证；
- 写作、工具调用或多 Agent 已可用。

## 7. 一句话

**Memory 不再只是“未注入”状态展示：在相关任务中，系统实际注入了一条已启用的项目记忆，回答明确采纳并解释了使用了什么，UI 和 Trace 都可以复核。**
