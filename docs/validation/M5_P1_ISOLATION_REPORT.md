# M5 P1 交付报告 — 跨项目隔离与上下文恢复

> 日期：2026-11-19
> 状态：**A → B → A 真实运行完成，隔离检查全部通过**
> 范围：单 Agent、只读、DeepSeek、两个独立项目
> 不包含：多 Agent、写工具、并发多项目、完整缓存/索引压力测试

## 1. 用户现在能实际做什么

- 在项目 A 中完成任务，文件引用与项目 A 记忆只属于 A；
- 切换到项目 B，不残留 A 的文件证据或 project-scope 记忆；
- 切回项目 A，能够恢复 A 的正确上下文、引用、记忆与 Trace；
- 每次任务都有独立 runId、Verifier 结论和证据。

## 2. 两个项目

### Project Alpha

```text
根目录：C:\p2-evidence\m5-p1-project-alpha
文件：alpha/README.md、alpha/docs/architecture.md
记忆：Project Alpha 的主要入口是 alpha-cli；关键模块是 alpha-ingest 和 alpha-query。
```

### Project Beta

```text
根目录：C:\p2-evidence\m5-p1-project-beta
文件：beta/README.md、beta/docs/architecture.md
记忆：Project Beta 的主要入口是 beta-cli；关键模块是 beta-report 和 beta-scheduler。
```

## 3. 三次真实运行

| 顺序 | 项目 | runId | 耗时 | Verifier | 引用文件 | 注入记忆 |
|---|---|---|---|---|---|---|
| A1 | Alpha | `eba1ffa3-5ae5-4e27-8755-570f850a4304` | 1.6s | verified | `alpha/README.md`、`alpha/docs/architecture.md` | Alpha fact 1 条 |
| B1 | Beta | `8fd56c26-4d69-4a08-ab06-1c1254bc2599` | 1.1s | verified | `beta/README.md`、`beta/docs/architecture.md` | Beta fact 1 条 |
| A2 | Alpha（恢复） | `0afd42ce-7f4f-4e1f-972e-07cee7258064` | 1.1s | verified | `alpha/README.md`、`alpha/docs/architecture.md` | Alpha fact 1 条 |

三次均：

- 使用 `deepseek-chat`；
- 每个任务只发起 1 次 `/api/ask/stream` SSE 请求；
- UI 显示“记忆 · 本次注入 1 条”；
- Trace 显示 retrieve → prompt → generate → verify。

## 4. 隔离检查

| 检查点 | A1 | B1 | A2 | 结果 |
|---|---|---|---|---|
| 项目根目录 | Alpha | Beta | Alpha | PASS |
| 文件引用仅当前项目 | alpha/* | beta/* | alpha/* | PASS |
| 文件证据仅当前项目 | alpha/* | beta/* | alpha/* | PASS |
| 项目记忆仅当前项目 | Alpha | Beta | Alpha | PASS |
| 回答内容匹配当前项目 | Alpha | Beta | Alpha | PASS |
| 无另一项目 project-scope 记忆 | PASS | PASS | PASS | PASS |
| runId 独立 | 是 | 是 | 是 | PASS |
| Verifier 基于当前证据 | verified | verified | verified | PASS |

Memory 列表：

- Alpha 创建后：1 条 active fact；
- Beta 创建前：0 条；创建后：只有 Beta fact；
- 切回 Alpha：Alpha fact 仍在，未出现 Beta 记忆；
- Alpha 恢复后出现的 2 条 `proposed` glossary 是 A1 回答自动生成的待确认记忆，未自动注入。

## 5. 一个非阻断的 UX 观察

A2 中，Alpha 记忆被实际注入（`result.memories=1`，Trace `memories 1`），但模型回答写“本次回答仅依据当前项目证据，未使用记忆”。UI 同时显示“记忆 · 本次注入 1 条”。

这说明 UI 的“注入”只表示记忆进入模型上下文，不等于模型一定采纳。P1 完成后已把 UI 和 Trace 统一改为“注入”口径，由回答正文说明是否采纳。该问题不影响 P1 隔离结论，也不是跨项目污染。

## 6. 证据

```text
C:\p2-evidence\m5-p1-run-20261119T154816Z\
  p1-a1-result.png
  p1-a1-trace.png
  p1-b1-result.png
  p1-b1-trace.png
  p1-a2-result.png
  p1-a2-trace.png
  p1-memory-alpha.png
  p1-memory-beta.png
  M5_P1_RESULT.json
```

三次运行的结构化结果、引用文件、记忆内容与隔离布尔值均在 `M5_P1_RESULT.json`。

## 7. 边界

本次证明：

- 两个独立项目的根目录、文件检索、project-scope Memory、引用和 Trace 在 A→B→A 过程中保持隔离；
- 切回 A 能恢复 A 的正确上下文。

不表示：

- 大量项目、并发任务或缓存失效场景已覆盖；
- 记忆召回质量、冲突处理或跨项目全局记忆已验证；
- 写工具、多 Agent 或办公自动化已可用。

## 8. 一句话

**StartNight 已经可以连续在两个真实项目之间切换：A 的文件、记忆、引用和 Trace 不会泄漏到 B，切回 A 也能恢复 A 的正确上下文。**
