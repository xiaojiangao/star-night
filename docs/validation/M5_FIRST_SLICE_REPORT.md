# M5 第一刀交付报告 — 真实模型驱动的单 Agent 闭环

> 日期：2026-11-19
> 状态：**真实端到端运行成功，待产品验收**
> 范围：单 Agent、只读、DeepSeek、真实项目文档
> 不包含：写工具、文件修改、多 Agent、Supervisor、办公自动化

## 1. 用户现在能实际做什么

在 StartNight 桌面应用中：

1. 打开一个本地项目；
2. 输入任务；
3. 使用已配置的 DeepSeek 生成真实回答；
4. 查看引用文件与行号、证据包、Verifier 结论、耗时；
5. 明确看到 Memory 是否参与；
6. 打开 Trace，回看 retrieve → prompt → generate → verify 执行过程。

## 2. 本次真实运行

| 项 | 值 |
|---|---|
| 项目 | `C:\p2-evidence\m5-startnight-project`（8 个真实项目文档） |
| 问题 | 总结这个项目的目标、主要入口和关键模块，并给出引用来源。 |
| Provider / Model | `deepseek` / `deepseek-chat` |
| 实际 HTTP 请求 | 1 次（`/api/ask/stream`，SSE） |
| `runId` | `6ee025ef-902e-49cd-8bd3-05e99ee615b9` |
| `agentRunId` | `ab2f37cf-d585-468d-a605-1811c6e7a346` |
| UI 显示耗时 | 2.6s |
| 驱动端到端耗时 | 3.14s（点击发送到 done） |
| Usage | input 4116 / output 408 tokens |
| 回答长度 | 1219 字符 |
| 引用 | 3 条 |
| 证据 | 8 条 |
| Memory | 0 条，UI 明确显示“记忆 · 本次未注入” |
| Verifier | `verified` |
| targetBinding | `not_applicable`（项目范围问题，未指定文件） |
| sourceValidity | `valid`（8 个文件均为 CURRENT） |
| citationIntegrity | `valid`（3/3 supported） |
| answerSupport | `supported` |
| Trace 步骤 | retrieve #0 → prompt #1 → generate #2 → verify #3；6 条 bus events |

真实引用来源：

```text
docs/M5_AGENT_TOOL_RUNTIME_DESIGN.md:27-58
README.md:81-116
README.md:366-400
```

证据包覆盖：

```text
docs/PRD.md:426-453
docs/TECH_DESIGN.md:1708-1737
README.md:81-116
docs/TECH_DESIGN.md:1941-1987
docs/KERNEL_ARCHITECTURE.md:566-591
docs/PRD.md:580-603
docs/M5_AGENT_TOOL_RUNTIME_DESIGN.md:27-58
README.md:366-400
```

## 3. 链路结果

| 环节 | 结果 |
|---|---|
| 项目打开 | PASS（通过真实 UI“打开项目”对话框） |
| 项目索引 | PASS（8 文件 / 323 片段） |
| 真实 DeepSeek 调用 | PASS（1 次 SSE 请求） |
| 上下文检索 | PASS（8 条证据来自实际文档） |
| 引用与证据 | PASS（3 条引用，8 条证据，引用 3/3 supported） |
| Verifier | PASS（verified；来源、引用、支持均 valid/supported） |
| Memory 展示 | PASS（0 条，显式显示未注入） |
| 耗时展示 | PASS（UI 2.6s） |
| Trace | PASS（4 步 + 6 条 bus events） |
| 写操作 / 工具副作用 | 未执行 |

## 4. 发现的断点与最小修复

### 断点 1：测试驱动没有打开目标项目

- 首轮与第二轮 UI 实际沿用了服务端 `lastRoot`（`D:\AI workspace`），回答引用了 `secondbrain` 资料；
- 原因：应用启动时以服务端项目历史为准，localStorage 的 root 会被覆盖；
- 修复：测试驱动改为通过真实 UI 的“打开项目”对话框打开 `m5-startnight-project`；
- 未修改 AgentRuntime、Memory、Verifier、API 或项目选择逻辑。

### 断点 2：UI 未明确显示 Memory 是否参与，也没有耗时

- 修复：`renderer/src/App.tsx` 仅增加两处展示：
  - 助手消息 meta 显示耗时；
  - 结果区始终显示“记忆 · 本次注入 N 条 / 本次未注入”。
- 未修改检索、Memory、Verifier 或模型调用逻辑。

## 5. 验证

```text
npm test:          636/636 PASS
npm run test:docs: 21/21 PASS
npm run arch:lint: PASS
```

真实运行截图与结构化结果：

```text
C:\p2-evidence\m5-startnight-run-20261119T153050Z-r4\
  m5-result.png
  m5-trace.png
  M5_RESULT.json
```

历史诊断运行（项目根目录错误，保留）：

```text
C:\p2-evidence\m5-startnight-run-20261119T152738Z\
C:\p2-evidence\m5-startnight-run-20261119T152900Z-r2\
```

## 6. 边界

本次交付只证明：

- 单 Agent、只读、单 Provider（DeepSeek）的真实任务闭环；
- 项目上下文、引用、证据、Verifier、Memory 状态与 Trace 来自同一次真实运行；
- 用户可以实际完成并查看任务。

不表示：

- 写工具、文件修改或多 Agent 已可用；
- Provider 全面兼容、长上下文、结构化输出或生产稳定性；
- Memory 检索能力已验证（本次项目没有启用记忆，结果为 0 条）。

## 7. 一句话

**用户现在可以在 StartNight 中打开真实项目，用 DeepSeek 完成一次有上下文、有引用、有 Verifier、有 Memory 状态、有耗时和 Trace 的只读任务，并看到可追溯的证据。**
