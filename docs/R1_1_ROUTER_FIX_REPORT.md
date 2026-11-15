# R1.1-ROUTER-002 最小闭环修复报告

> 日期：2026-11-15  
> 阶段：A Router Contract / B Tool Orchestrator / C Scope 与消歧 / D Evidence 与结论状态 / E Runtime Metadata 与 Trace  
> 前置审计：`docs/R1_1_ROUTER_AUDIT.md`  
> 验收证据：`D:\AI workspace\R1_EVIDENCE_20261115\ROUTER-002\acceptance\`

## 0. 结论

五阶段最小闭环已实施，未重写 RAG、未新增 Agent、未改 Schema。

- `t.md写了什么`（无空格）现在进入 `file-content`，不再退化到 RAG。
- 同名文件不再任意取第一个：返回 `ambiguous`、候选列表与 target binding，不读取任何文件。
- 指定文件直接读取当前原文件；来源、目标、引用、支持四个维度独立。
- 默认 Scope 排除 `test/tests/__tests__/fixture/fixtures/tmp/temp/_setup_tmp/*evidence*`，并在回答中显示；可通过 `.startnight/scope.json` 或 `STARTNIGHT_SCOPE_EXCLUDES` 调整。
- 运行时元数据拆分 provider/configured/request/server reported；结论三态由结构化结果计算。
- Trace 通过 loop events 记录 router/tool 调用。

自动化：**198/198** 通过（ROUTER-002 阶段；含 ROUTER-003/004/005 当前为 **208/208**），`npm run arch:lint` 通过。  
真实验收：Mock 7 项 + 真实 DeepSeek 2 项通过；真实文件读取证据见附录。

## 1. 阶段 A：Router Contract

`src/core/intent-router.js`：

- `FILE_TOKEN` 不再要求扩展名后有空格：`t.md写了什么`、`t.md是否存在`、`test.docx有什么内容`、`docs/a.md第三段是什么` 均可识别。
- 输出 `{kind, target, fileName, sourceKind, confidence}`。
- 内容意图新增：`有什么内容`、`包含什么`、`正文`、`第N段/部分`、`讲了什么`。
- Provider 身份问题归入 `runtime-metadata`。
- 开放知识问题保持 `knowledge`，不会被文件枚举误伤。

回归：

- `tests/intent-router.test.mjs` 覆盖中英文、空格/无空格、路径、段落、括号/标点。
- `t.md写了什么` 与 `t.md 写了什么` 分类一致。

## 2. 阶段 B：Tool Orchestrator

运行时不再“只有一个正则分支”，而是明确工具结果：

| 工具 | 触发 | 结果 |
|---|---|---|
| RuntimeMetadata | 模型/Provider 身份 | 结构化字段 + 服务端实际版本 UNKNOWN |
| FileDiscovery（enumerate） | 文件枚举 | 文件清单 + Scope |
| FileDiscovery（resolve） | 指定文件元数据/内容 | exact / unique / ambiguous + candidates |
| DirectRead | 指定文件内容 | 当前原文件内容，不读旧 Chunk |
| RAG | 开放知识 | FTS/向量检索 |

Trace 使用 `loop_events` 记录：

- `input → route`：原始问题、intent、target、scope
- `route → tool`：工具、参数、候选、状态、scope
- `route → tool`：DirectRead 读取结果
- `route → tool`：RAG 证据数与文件列表

不新增 step 数量，避免破坏既有 Trace 契约；`getTrace().loops` 可完整重放路由/工具选择。

## 3. 阶段 C：Scope 与消歧

### Scope

`FileDiscoveryService` 新增：

- `scope()` 返回 `root / collectionId / excludes / excludeNames / includeDefaultExcludes / includeUnindexed / configPath`。
- 初始默认排除：`_setup_tmp`、`tmp`、`temp`、`test`、`tests`、`__tests__`、`fixture`、`fixtures`、`*evidence*`。  
  **该规则已在 ROUTER-003 修正**：目录名不再默认代表内容用途；当前默认只排除 `_setup_tmp/tmp/temp`，见 `docs/R1_1_SCOPE_FIX_REPORT.md`。
- 可通过 `.startnight/scope.json` 调整：

```json
{
  "exclude": ["R1_EVIDENCE_20261115", "some/large/dir"],
  "excludeNames": ["my-temp"],
  "includeDefaultExcludes": false
}
```

- 也支持 `STARTNIGHT_SCOPE_EXCLUDES=path1;path2`。
- 枚举/元数据回答显示实际 Scope 与排除规则。

### 消歧

`resolveCandidates()`：

1. 精确相对路径优先；
2. 唯一 basename 才自动选择；
3. 同一 basename 多匹配 → `status=ambiguous`，返回候选，不读取任何文件；
4. 当前文件上下文 `preferredPath` 可缩小候选，但仍有多个时仍返回歧义；
5. 禁止任意取第一个。

真实 Workspace 中 `_setup_tmp` 与 `R1_EVIDENCE*` 默认被排除后，`t.md` 不再被错误读取；无匹配时返回带 Scope 的 `not_found`。在干净的双 `t.md` 夹具中返回 2 个候选并要求完整相对路径。

## 4. 阶段 D：Evidence 与结论状态

### 四个验证维度

`verifyAnswer` / 确定性回答现在包含：

| 维度 | 含义 |
|---|---|
| `targetBinding` | 证据是否对应用户指定目标文件 |
| `sourceValidity` | 来源是否存在、在 Scope 内、是否 CURRENT |
| `citationIntegrity` | 引用文字是否真实存在 |
| `answerSupport` | 引用是否支持问题 |

规则：

- Target Binding 失败 → 不得 `verified`；
- Source Validity 失效 → 不得 `verified`；
- Answer Support 未通过 → 不得 `verified`；
- 四项不能相互替代；
- 指定文件直接读取的 `targetBinding=valid`，`sourceValidity=valid`。

### 结论三态

`extractClaims` 增加 `sourceKind`：

- RuntimeMetadata / FileInventory / FileMetadata / FileResolution / 确定性 FileContent → `CONFIRMED`（除非明确说“未知”）。
- 文件枚举无结果：“项目内没有找到 Word 文档”属于确定性否定事实，计为 CONFIRMED。
- 服务端实际模型版本不可得 → UNKNOWN。
- RAG 仍按引用核验计算。

## 5. 阶段 E：Runtime Metadata 与 Trace

模型身份响应新增：

```json
"runtimeMetadata": {
  "providerId": "anthropic",
  "configuredModelId": "deepseek-chat",
  "requestModelId": "deepseek-chat",
  "serverReportedModel": null,
  "source": "runtime_metadata"
}
```

- `configuredModelId` 只代表请求配置，不冒充服务端实际模型；
- `serverReportedModel` 为空时，回答明确“服务端实际部署版本未知”；
- 模型身份不再经过 RAG。

## 6. 真实验收

### Mock / 真实文件（`router-acceptance.mjs`）

| 场景 | 结果 |
|---|---|
| 你是什么模型 | `runtime-metadata`，claim confirmed，server model UNKNOWN |
| doc有哪些 | Scope 排除测试/证据目录，返回真实文件清单 |
| t.md写了什么（Workspace 根） | 默认 Scope 内无 t.md，`not_found` + Scope |
| t.md写了什么（双同名夹具） | `ambiguous`，2 候选，不读取 |
| startnight/README.md写了什么 | `file-content`，target valid，直接读取 |
| startnight/README.md是否存在 | `MODIFIED` + Scope（README 在验收期间被修改，状态正确报告） |
| _setup_tmp/t.md写了什么 | 默认 Scope 排除，`not_found` |

### 真实 DeepSeek

- `startnight/README.md写了什么`：`file-content`，`targetBinding=valid`，`sourceValidity=valid`，`citationIntegrity=valid`，引用文件 `startnight/README.md`。
- `你是什么模型`：`runtime-metadata`，confirmed=3，`deepseek-chat`，provider `anthropic`，server reported UNKNOWN。
- 日志：
  - `acceptance/real-deepseek-readme.json`
  - `acceptance/real-deepseek-identity.json`

## 7. 回归测试

- `npm test`：**198/198**。
- 新增/更新：
  - `tests/router-002.test.mjs`：无空格、歧义、候选、Trace、目标绑定。
  - `tests/intent-router.test.mjs`：单/多文件、路径、段落、中英文。
  - `tests/file-discovery.test.mjs`：Scope 配置、未索引格式、MODIFIED/DELETED/重命名。
  - `tests/evidence-verification.test.mjs`：Target Binding、来源失效、回答支持。
  - `tests/file-intent-api.test.mjs`：端到端文件/证据路径。

## 8. 已知限制

- `.doc/.docx/.xls/.xlsx` 仍只做发现与明确 `UNSUPPORTED_FORMAT`，没有解析器。
- Scope 默认只排除明确临时目录；`test/tests/fixtures/evidence` 由用户 Scope 配置决定，见 `docs/R1_1_SCOPE_FIX_REPORT.md`。
- `answerSupport` 仍是确定性启发式（文件名、唯一标识、主题词重合），不是语义裁判。
- 同名文件消歧目前要求完整相对路径，尚未提供 UI 点选候选（API 已返回候选）。
- 真实 DeepSeek 的服务端实际部署模型版本仍不可得，按 UNKNOWN 处理。

## 9. 证据索引

| 文件 | 内容 |
|---|---|
| `ROUTER-002/acceptance/ask-E1.json` | 运行时身份 + Trace |
| `ROUTER-002/acceptance/ask-A2.json` | Scope + 枚举 + 三态 |
| `ROUTER-002/acceptance/ask-C1-workspace.json` | Scope 内无目标 |
| `ROUTER-002/acceptance/ask-C1-ambiguous.json` | 同名歧义 + 候选 + 不读取 |
| `ROUTER-002/acceptance/ask-C1-exact.json` | 精确路径直接读取 |
| `ROUTER-002/acceptance/ask-B1.json` | 元数据 + Scope |
| `ROUTER-002/acceptance/ask-S1.json` | 默认 Scope 排除 |
| `ROUTER-002/acceptance/real-deepseek-readme.json` | 真实 DeepSeek 文件读取 |
| `ROUTER-002/acceptance/real-deepseek-identity.json` | 真实 DeepSeek 身份 |
