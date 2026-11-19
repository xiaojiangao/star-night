# M5 Provider 变更影响分析交付报告

> 日期：2026-11-20
> 状态：**真实端到端运行成功，待产品验收**
> 范围：单 Agent、只读、DeepSeek、真实源码
> 不包含：动态执行追踪、反射/依赖注入解析、多 Agent、写工具

## 1. 用户现在能实际做什么

在 StartNight 中问：

```text
如果修改 src/core/provider.js 中的 Provider 创建和调用逻辑，
会影响哪些模块、函数和用户功能？
```

系统现在会给出：

- **直接影响**：谁直接 import / 调用 Provider 的符号；
- **间接影响**：沿调用关系向上追踪到的 handler、Runtime、路由；
- **依赖关系**：import、工厂函数、类、注入实例；
- **用户入口**：受影响的 `/api/...` 路由与 handler；
- **风险判断**：签名契约、异常、超时/取消、流式、凭据传递、可达性；
- **证据与盲区**：每项给文件和行号，并区分“已确认 / 可能 / 静态无法确认”。

它回答的是“改这里会影响哪里”，而不是只说“Provider 是什么”。

## 2. 实现方式（复用现有关系表，不扩架构）

没有新增 Agent，也没有新增代码知识图谱。影响分析直接复用 M5 代码关系表，并只加了一列：

```text
schema 51: code_calls.caller_owner
```

用途：区分 `ModelRouter.create` 与其它同名 `create`，避免间接追踪串线。

分析流程：

1. **目标解析**：从问题中识别文件路径（如 `src/core/provider.js`）或符号；
2. **直接边**：
   - 目标模块的 import；
   - 导入符号的直接调用点；
   - 目标工厂/类创建的实例方法调用；
   - `provider.generate` / `client.generate` 这类注入实例调用（接收者名称推断，标记“可能”）；
3. **反向 BFS**：从已确认的直接调用者出发，沿 `callee → caller` 向上追踪 2–3 层；
4. **分类**：
   - `confirmed`：生产代码 + 直接 import/调用；
   - `possible`：间接调用、接收者类型推断、未导入的同名调用；
   - 测试代码单独列出，不计入生产影响；
   - 设计文档只作为“提及”，不是依赖；
5. **用户入口**：将受影响 handler 与同文件、调用行相邻的路由字面量关联；
6. **风险**：签名、异常、超时/取消、流式、凭据、入口可达性；
7. **盲区**：动态调用、反射、字符串拼接、事件总线、同名冲突、未解析接收者。

关系证据以 `impact` 字段进入现有证据包，提示词增加静态影响摘要，UI 增加“变更影响分析”面板。

## 3. 真实运行

### 3.1 环境

| 项 | 值 |
|---|---|
| 项目 | `C:\p2-evidence\m5-impact-project`（14 个真实源码/设计文件） |
| 索引 | 14 文件 / 384 chunks / 396 符号 / 2417 调用 |
| 模型 | `deepseek-chat` |
| 请求 | 1 次 `/api/ask/stream` |

### 3.2 结果

| 项 | 值 |
|---|---|
| `runId` | `c9467fb4-b62e-495e-935c-991986510374` |
| `agentRunId` | `37276937-2041-482d-8984-4e96de4cee37` |
| 耗时 | 7.1s |
| Usage | input 11180 / output 1313 |
| 回答长度 | 3609 字符 |
| 证据 | 33 条，其中影响证据 16 条 |
| 引用 | 20 条，全部 supported |
| Verifier | `verified` |
| 记忆 | 本次未注入 |

### 3.3 模型实际给出的影响范围

直接影响（已确认）：

```text
src/core/model-router.js:264  ModelRouter.create → createProvider
src/server.js:3836            handleModels → listOllamaModels
```

直接影响（可能，实例推断）：

```text
src/core/runtime.js:1761      ask → provider.generate
src/server.js:3301            handleProposalGenerate → client.generate
```

间接影响（深度 2–3）：

```text
handleAsk、handleAskStream、handleResume、handleAgentToolRun、
handleAgentRun、handleProposalGenerate、route、routeFor
```

用户入口：

```text
/api/models、/api/ask、/api/ask/stream、/api/resume、
/api/agent-tools/run、/api/agents/run
```

风险：

- 导出符号契约：`generate`、`createProvider`、`listOllamaModels`；
- 超时/取消/网络：目标文件静态命中 28 处；
- 异常行为：27 处；
- 流式输出：10 处；
- 凭据/端点：31 处；
- **直接调用点只有 4 个，但静态可达 7 个用户入口**——影响范围不能按调用数量判断。

回答明确写出：

- 以上均为静态代码关系，不是运行时证明；
- 动态调用、反射、`apply/call`、字符串拼接、事件总线、依赖注入容器无法确认；
- 同名函数可能来自其它模块；
- 测试代码与设计文档不计入生产影响。

## 4. 本次修复的关键问题

### 4.1 路径限定文件名被 answer-support 误判

问题：问题中写的是 `src/core/provider.js`，`assessAnswerSupport` 只把证据文件 basename 与完整路径比较，导致正确证据被判“不包含该文件”，在生成前直接返回 not_found。

修复：同时比较完整路径、路径后缀和 basename；新增回归断言。

### 4.2 影响证据覆盖不足

问题：首轮通过的回答中，部分间接调用/import 只有摘要没有独立证据编号，模型只能写“无法确认”。

修复：影响证据扩展到 16 条，覆盖全部直接调用、8 条间接调用、import 依赖和目标定义；提示词中的影响摘要逐项带 `[E#]`。

### 4.3 单行 class 方法未提取

问题：`class X { run() {} }` 写法中方法在 class 声明同一行，旧扫描从下一行开始，丢失方法及调用者归属。

修复：class 行从 body 起点开始扫描；影响分析因此能正确识别 `ModelRouter.create`。

## 5. 验证

```text
npm test:          645/645 PASS
npm run test:docs: 21/21 PASS
npm run arch:lint: PASS
```

新增 `tests/impact-analysis.test.mjs`：

- 影响问题识别；
- 直接 / 间接 / 测试分离；
- 用户入口与路由配对；
- 风险分级（签名、异常、流式、可达性）；
- `impact` 证据字段与提示词；
- 路径限定文件名的 answer-support；
- 非影响问题不触发影响分析。

真实运行证据：

```text
C:\p2-evidence\m5-impact-run-20261119T163730Z\
  M5_RESULT.json
  m5-impact.png
  m5-result.png
  m5-trace.png
  m5-driver.mjs
  app.log ... app7.log
```

交付记录：

```text
docs/validation/M5_CODE_RELATIONS_REPORT.md
docs/validation/M5_IMPACT_ANALYSIS_REPORT.md
```

## 6. 边界

本次证明：

- 静态调用/import 图可以支撑“改这里会影响哪里”的第一版工程回答；
- 能区分直接、间接、可能、测试/设计文档；
- 能沿较少直接调用找到更多用户入口；
- 证据不足时明确保留“无法确认”。

不表示：

- 已覆盖动态调用、反射、事件总线、依赖注入容器；
- 已做运行时影响模拟；
- 已做跨语言或跨包解析；
- 已支持自动修改或自动修复。

## 7. 一句话

**StartNight 现在不仅能回答“代码怎么工作”，还能回答“如果我改这里，会影响哪些模块、函数和用户功能”，并把每个影响点落到文件、行号和证据编号上。**
