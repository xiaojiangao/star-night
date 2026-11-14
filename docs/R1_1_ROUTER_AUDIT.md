# R1.1-ROUTER-002 运行时自知、文件发现与直接读取审计

> 日期：2026-11-15  
> 状态：**FAIL（审计阶段基线）**。修复前只读审计；修复后复测见 `docs/R1_1_ROUTER_FIX_REPORT.md`。  
> 当前代码：`947dd56`（P0 FILE-001 修复之后；ROUTER-002 修复前基线）  
> 复现环境：开发服务 `http://127.0.0.1:4173`，项目根 `D:\AI workspace`，真实文件系统；Mock 用于可重复路由记录，另用真实 DeepSeek（`env-deepseek`）复现同一条失败路径。  
> 原始证据：`D:\AI workspace\R1_EVIDENCE_20261115\ROUTER-002\logs\`

## 0. 结论摘要

本次不是“模型回答不好”，而是**任务路由和事实来源绑定仍然失败**：

1. `t.md写了什么`（文件名后无空格）没有被识别为文件读取，落回 RAG，最终用测试脚本、测试日志、测试报告回答“未找到正文”。
2. `t.md 写了什么`（有空格）虽然进入了直接读取，但把 `_setup_tmp/t.md` 当成了目标文件；工作区里有 5 个同名 `t.md`，系统没有报告歧义，也没有返回目标路径。
3. 文件枚举确实不再依赖 Chunk，但枚举结果是当前 `D:\AI workspace` 根内的全部 Word 文件，包含测试夹具与 `startnight/test/新建 Microsoft Word 文档.docx`。它们在这个根内，不是越权；但测试产物污染了结果，且响应没有明确的 Scope/排除规则。
4. 运行时身份查询的数据源已经正确，但结论三态把它算成 2 条“推断”，没有算成“已确认”；原因是 `extractClaims` 只承认带引用的 claim。
5. 验证维度虽然存在，但 `sourceValidity` 校验的是“被引用文件”，不是“任务目标文件”；所以测试脚本/日志可以因为自身 CURRENT 而通过来源检查，继续支撑一个错误答案。

**R1.1-ROUTER-002 当前判定：FAIL。** 没有真实文件读取证据，不允许 PASS。

## 1. 复现矩阵

| ID | 问题 | 分类器结果 | 实际意图 | 目标数据源 | 实际证据 | 结果 |
|---|---|---|---|---|---|---|
| E1 | 你是什么模型 | runtime-metadata | runtime-metadata | 当前请求运行时字段 | 无 | 数据正确；结论三态错误（0 confirmed / 2 inferred） |
| A2 | doc有哪些 | file-enumeration | file-enumeration | Workspace 文件系统 | 19 个 Word 文件 | 功能可用；Scope 未显式说明，含测试夹具 |
| C1a | t.md写了什么 | **knowledge** | knowledge | 应为 t.md 原文 | 测试脚本/日志/报告 | **FAIL：未读取目标文件，却 `verified`** |
| C1b | t.md 写了什么 | file-content | file-content | 应为 t.md 原文 | `_setup_tmp/t.md` | **FAIL：同名歧义，读了错误文件** |
| B1a | t.md是否存在 | **knowledge** | knowledge | 应为文件元数据 | 测试脚本/日志 | **FAIL** |
| B1b | t.md 是否存在 | file-metadata | file-metadata | 文件元数据 | `_setup_tmp/t.md` | 路由正确，目标选择仍错误 |
| C4a | test.docx写了什么 | **knowledge** | knowledge | 应为 test.docx | 测试日志/脚本 | **FAIL** |
| D2 | T-MD-NEW-MARKER-8E2B 是什么 | knowledge | knowledge | 目标文件或知识 | 测试脚本/日志 | 证据来源替代；`verified` |

真实 DeepSeek 复现：

- `logs/real-deepseek-t-md-no-space.json`：`intent=knowledge`，回答“未找到 t.md 正文”，引用测试脚本/日志，`status=verified`。
- `logs/real-deepseek-t-md-space.json`：`intent=file-content`，读取 `_setup_tmp/t.md`，回答的是 MiniMax H3 模型说明，不是用户所指的 `t.md`。

## 2. 实际调用链

### 2.1 `t.md写了什么`（无空格）

```text
POST /api/ask
  → handleAsk
  → classifyQuestion("t.md写了什么")
      FILE_TOKEN 要求扩展名后是空格/标点/结束；这里是“写”
      → 不匹配 → kind = knowledge
  → ensureIndexed（项目已有索引）
  → createKnowledgeService / FileDiscoveryService
  → AgentRuntime.run
  → runtime.ask
      intent = knowledge
      → search / searchAsync（FTS + hash embedding）
      → 命中测试脚本、日志、报告（因为文本里出现 "t.md"）
      → prompt/generate/verify
      → answerSupport 看到 "md"/"写了什么" 等词出现在测试文件中
      → status = verified
```

Trace 证据（`logs/ask-C1-no-space.json`）：

```json
retrieve: {"question":"t.md写了什么","filePath":null,...}
prompt:  {"evidenceIds":["E1"..."E8"]}
generate:{"model":"mock","evidenceCount":8}
verify:  {"citations":3,"unresolved":[]}
```

这里没有 `router` 或 `tool` 步骤，无法从 Trace 直接看出“为什么没有走文件读取”。

### 2.2 `t.md 写了什么`（有空格）

```text
classifyQuestion → file-content, fileName="t.md"
→ FileDiscoveryService.get("t.md") 失败（根下没有 t.md）
→ findByName("t.md")
     工作区内 5 个 t.md：
       R1_EVIDENCE_20261115/FILE-001/fixture-accept/t.md
       R1_EVIDENCE_20261115/FILE-001/fixture-degradation/t.md
       R1_EVIDENCE_20261115/FILE-001/fixture-intent/t.md
       R1_EVIDENCE_20261115/FILE-001/fixture/t.md
       _setup_tmp/t.md
     findByName 返回排序后的第一个匹配：_setup_tmp/t.md
→ knowledge.readDocument("_setup_tmp/t.md")
→ 直接读取成功 → 回答 MiniMax H3 内容
```

Trace 证据（`logs/ask-C1-space.json`）：

```json
retrieve: {"intent":"file-content","file":"_setup_tmp/t.md","source":"filesystem"}
```

直接读取本身是成功的；失败点是**同名文件选择没有歧义处理**。

### 2.3 运行时身份

```text
classifyQuestion("你是什么模型") → runtime-metadata
→ finishDeterministic
→ answer = "当前模型：deepseek-chat…"
→ extractClaims({ answer, citations: [] })
→ 没有 citation → 所有非 unknown 句子 = inferred
```

Trace 只有 `verify` 步骤，没有 `answer-source`/`metadata` 步骤；`model` 字段来自请求配置，但没有 provider_id、configured_model_id、server_reported_model 等区分字段。

## 3. 缺陷

### ROUTER-01（P0）文件名边界错误

`src/core/intent-router.js:3` 的 `FILE_TOKEN` 要求扩展名后必须是空格、标点或结束：

```js
(?=$|[\s"'“”‘’）)，,。？?：:；;])
```

中文书写经常没有空格（`t.md写了什么`、`t.md是否存在`、`test.docx有什么内容`），因此：

- 文件名不进入 `fileName`；
- 文件内容/元数据意图全部退化为 `knowledge`；
- `verifyAnswer` 中的同名正则也不识别，Answer Support 无法执行目标文件约束。

这不是 Prompt 问题，也不是模型问题；是确定性路由的 token 边界问题。

### ROUTER-02（P0）没有真正的 Tool Orchestrator

当前 `classifyQuestion` 只是一个窄正则函数，嵌在 `runtime.ask` 内；没有显式的工具选择记录。结果是：

- 路由决策不可从 Trace 直接审计；
- 意图只是“是否走某个分支”，不是“目标 + 数据源 + 工具契约”；
- 文件发现、直接读取、RAG、运行时元数据没有统一的 ToolResult 结构；
- 无法在验证阶段判断“这个答案是否来自任务要求的数据源”。

### ROUTER-03（P0）同名文件歧义与 Scope 缺失

- 工作区有 5 个 `t.md`，`findByName` 返回第一个，而不是：
  - 精确相对路径优先；
  - 唯一 basename 才自动选择；
  - 多个匹配时返回 `AMBIGUOUS` 并列出候选；
  - 或要求用户指定路径。
- `FileDiscoveryService` 有 `root`，但问答响应没有结构化 `scope`（根、集合、排除规则、是否包含测试/证据目录）。
- 枚举结果 19 个 Word 文件全部在 `D:\AI workspace` 内，因此**不是越权**；但测试夹具属于测试产物，污染了用户项目结果。需要显式排除或让用户选择根。
- `_setup_tmp` 这类内部临时目录未被忽略，却包含一个 `t.md`，进一步放大歧义。

### ROUTER-04（P0）证据来源替代

用户请求“读取 t.md 正文”，系统实际检索的是：
- 测试脚本；
- 测试日志；
- 测试报告；
- 历史提问记录。

这些文件本身是 CURRENT 的，引用也逐字存在，所以 `sourceValidity=valid`、`citationIntegrity=valid`、`answerSupport=supported`；但它们**不是任务目标数据源**。

当前 `sourceValidity` 的语义是“引用文件是否存在且新鲜”，不是“引用文件是否是任务要求的目标”。需要新增 `targetSourceBinding`：
- 任务目标：`t.md`；
- 证据来源：必须是该目标文件（或明确说明无法读取）；
- RAG 命中的其他文件不能替代。

### ROUTER-05（P0）结论三态计算错误

`src/core/claims.js:66-83`：

- 有 citation 且引用 supported → `confirmed`；
- 没有 citation → `inferred`；
- 只有 `UNKNOWN_HINTS` 才 → `unknown`。

因此确定性回答（模型身份、文件清单、文件元数据）没有 citation，全部被计为 `inferred`：

- E1：`confirmed 0 / inferred 2 / unknown 0`；
- A2：`confirmed 0 / inferred 19`；
- B1b：`confirmed 0 / inferred 7`。

这不符合“直接读取运行时字段/文件清单即已确认”的语义。需要按来源等级计算：
- runtime_metadata 的 configured/request 字段可直接 `CONFIRMED`；
- server_reported 不可得 → `UNKNOWN`；
- 文件清单来自真实文件系统 → `CONFIRMED`；
- 文件元数据来自真实 stat/index registry → 按状态 `CONFIRMED`/`UNKNOWN`；
- RAG 证据才走 citation 三态。

### ROUTER-06（P1）运行时元数据字段不完整

响应只有 `model`，没有：

- `provider_id`
- `configured_model_id`
- `request_model_id`
- `server_reported_model`
- `source = runtime_metadata`

当前 `model` 是模型路由器选定的请求模型（例如 `deepseek-chat`），不能自动解释为服务端实际部署的精确模型版本。需要明确哪些是已确认、哪些是未知。

### ROUTER-07（P1）Scope / OUT_OF_SCOPE 未建模

当前只有 `searched.scope` 字符串（例如“项目 AI workspace”），没有：

- `scope.root`
- `scope.collections`
- `scope.excludes`
- `scope.includeUnindexed`
- `OUT_OF_SCOPE` / `ACCESS_DENIED` / `AMBIGUOUS`

所以“在哪个范围内有哪些文件”无法从响应中严格确认。

### ROUTER-08（P2）Trace 缺少路由记录

Trace 只有 retrieve/prompt/generate/verify；没有：

- `router.decision`：意图、目标、候选、选择理由；
- `tool.call`：FileDiscovery/DirectRead/RAG/RuntimeMetadata；
- `tool.result`：sourceKind、target、scope、status。

没有这些，无法回答“这次问题实际经过了哪些模块、调用了哪些接口、用了什么数据”。

## 4. Scope 专项结论

枚举 19 个 Word 文件均位于当前根 `D:\AI workspace`：

- `R1_EVIDENCE_20261115/FILE-001/fixture*`：本轮测试夹具；
- `startnight/test/新建 Microsoft Word 文档.docx`：仓库内历史文件；
- 其他 fixture 副本。

判定：

- **不是越权/跨 Workspace 泄漏**；它们确实在当前授权根内。
- **是测试产物污染**：`R1_EVIDENCE_*` 是证据目录，不应作为用户项目的默认可检索内容。
- 需要：
  1. 响应返回结构化 Scope；
  2. 把测试/证据目录加入默认排除或由用户显式纳入；
  3. 同名文件按路径消歧，而不是取第一个。

## 5. 修复边界（待人工确认后实施）

本轮**未修改** ROUTER-002 相关代码。建议下一轮只做以下最小闭环：

1. **Router contract**
   - 修复文件名 token：支持无空格、全角标点、中文紧邻；
   - 输出 `{kind, target, sourceKind, confidence, candidates}`；
   - 在 Trace 写入 `router.decision`。
2. **Tool Orchestrator**
   - 显式工具：RuntimeMetadata / FileDiscovery / DirectRead / RAG；
   - 每个工具返回统一 `sourceKind + target + scope + status`；
   - 不允许 RAG 结果替代显式目标文件。
3. **Ambiguity + Scope**
   - 精确路径优先；唯一 basename 才自动；多匹配返回 `AMBIGUOUS` 与候选列表；
   - 排除测试/证据目录，或显式返回 Scope；
   - 增加 `OUT_OF_SCOPE` / `ACCESS_DENIED`。
4. **Conclusion State**
   - 由工具/验证结果计算，不再只由 citation 决定；
   - 区分 CONFIRMED / INFERRED / UNKNOWN / NOT_FOUND / OUT_OF_SCOPE / ACCESS_DENIED / UNSUPPORTED_FORMAT。
5. **Runtime metadata**
   - 拆分 provider_id / configured_model_id / request_model_id / server_reported_model；
   - `source=runtime_metadata`；服务端实际版本不可得时明确 UNKNOWN。

## 6. 回归验收（待修复后执行）

- 无空格：`t.md写了什么`、`t.md是否存在`、`test.docx有什么内容`。
- 有空格与无空格行为一致。
- 同名 `t.md`：返回歧义候选，或按精确路径读取；不得默认 `_setup_tmp/t.md`。
- 文件枚举：Scope 明确；测试夹具/证据目录不混入默认结果。
- 修改/删除不重索引：旧 Chunk 不作为有效证据。
- 真实 DeepSeek 至少重复一次；Mock 不能替代真实文件读取证据。
- 结论三态：runtime metadata 与文件清单不得全部计为 inferred。
- Trace 必须能看到 router/tool 记录。

## 7. 证据索引

| 文件 | 内容 |
|---|---|
| `ROUTER-002/t-md-paths.txt` | 当前 WorkSpace 内 5 个 t.md 路径 |
| `ROUTER-002/logs/audit-summary.json` | 9 个问题的分类、实际意图、证据、三态 |
| `ROUTER-002/logs/ask-C1-no-space.json` | 无空格 t.md 的完整响应 + Trace |
| `ROUTER-002/logs/ask-C1-space.json` | 有空格 t.md 的完整响应 + Trace |
| `ROUTER-002/logs/real-deepseek-t-md-no-space.json` | 真实 DeepSeek 无空格失败 |
| `ROUTER-002/logs/real-deepseek-t-md-space.json` | 真实 DeepSeek 读错同名文件 |
| `ROUTER-002/logs/ask-E1.json` | 模型身份 + 三态 |
| `ROUTER-002/logs/ask-A2.json` | Word 枚举结果与 Scope |
| `ROUTER-002/logs/ask-B1-no-space.json` | 无空格存在性查询失败 |
| `ROUTER-002/logs/ask-C4-no-space.json` | 无空格 test.docx 失败 |

## 8. 判定

**R1.1-ROUTER-002：FAIL。**  
修复前不得进入 PASS，也不得通过修改 Prompt、关闭断言或给 `t.md` 加特例来通过。  
等待人工确认第 5 节的最小闭环后，再实施修复并重新做真实文件/真实 API 验收。
