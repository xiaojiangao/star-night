# Experience 迁移实验 v3：Runtime 真正执行迁移计划（2026-12-17）

## 运行基线

- 分支：`feat/experience-transfer-validation`（独立实验分支，未修改 PR #33）
- 实际运行提交：`0f43b4c8dcc70218b86b1c29318ace7bbc5250af`（`0f43b4c`）
- fixture：`deepseek-experience-transfer-v3`
- 模型：`deepseek-flash`（请求/实际服务模型一致）
- repeats：3；4 类任务 × C0/E2/E3 × 3 重复 = **36 条测量记录**
- 原始结果：`results.json`
- 保留 v1/v2 结果：`8bcd2cf`、`8ee67d3`

## v3 关键实现

- 新增 `E3`：DeepSeek 判断 + 规划后，将结构化步骤/依赖构造成 WorkPlan，交给生产 `WorkPlanRuntime` / `WorkPlanController` 执行；不是把计划拼进 Prompt。
- Runtime 管理步骤顺序与 `dependsOn` 依赖门禁，按步骤调用 `ToolRuntime`，基于已验证 `file.search` 命中动态绑定 `file.read` / `file.stat`，逐步校验证据/callId/contentHash，并在失败时阻断依赖步骤。
- 新增 `direct_reuse` 任务（期望 `direct`）、`same_kind_variant` / `cross_scenario_transfer`（期望 `adapt`）、`negative_transfer_trap`（期望 `reject`），记录 `expectedDecision` / `decision` / `decisionCorrect` / `decisionAccuracy`。
- 规划器收到授权工具列表（含 `inputSchema`），但仍不接收目标路径、标准答案或 `capabilityInputs`。
- 每条记录继续记录 decision / planning / execution / verification 四阶段耗时、模型调用、工具调用和 Token。

## 总体结果

| 实验组 | 严格通过 | 判断准确率 | 中位耗时 | 平均 Tokens | 平均模型调用 | 平均工具调用 |
|---|---:|---:|---:|---:|---:|---:|
| C0 | 11/12 (91.7%) | N/A | 5270.4ms | 10607.1 | 3.67 | 6.92 |
| E2 | 12/12 (100%) | 75% (9/12) | 28931.5ms | 24588.7 | 5.58 | 7.17 |
| E3 | 12/12 (100%) | 75% (9/12) | 20781.7ms | 12944.3 | 2.75 | 6.25 |

## 分类结果

| 类别 | C0 | E2 | E3 | E2/E3 判断 |
|---|---:|---:|---:|---|
| `direct_reuse` | 3/3 | 3/3 | 3/3 | 0/3 正确（全部判为 `adapt`） |
| `same_kind_variant` | 3/3 | 3/3 | 3/3 | 3/3 `adapt` 正确 |
| `cross_scenario_transfer` | 3/3 | 3/3 | 3/3 | 3/3 `adapt` 正确 |
| `negative_transfer_trap` | 2/3 | 3/3 | 3/3 | 3/3 `reject` 正确（回退普通 Agent） |

## 三个研究问题

### 1. 计划是否真正由 Runtime 执行？

是。E3 的 9 个正向/直接任务全部生成 WorkPlan 并交给生产 `WorkPlanRuntime` / `WorkPlanController` 执行：

- 9/9 `planExecution.status = succeeded`
- 步骤依赖、工具调用、步骤证据校验、内容哈希校验与最终答案汇总均由 Runtime 完成
- 例：同类变体计划 `search-source-candidates → search-decoy-candidates → read-source-files(fromStep=search-source-candidates)`，三步均 `verified` 并有独立 `tool_call` 证据
- E3 正向计划执行阶段平均 **70.1ms、0 模型调用、0 Tokens、5.44 次工具调用**
- 负迁移陷阱 E3 3/3 判 `reject` 并回退普通 Agent，不执行旧计划

### 2. 适用性判断是否可靠？

部分可靠，direct 边界仍未通过：

- `reject`：负迁移陷阱 E2/E3 3/3 正确
- `adapt`：同类变体与跨场景迁移 E2/E3 6/6 正确
- `direct`：`direct_reuse` 与源任务文本相同，但 E2/E3 全部判为 `adapt`（0/3）。原因是源 Experience 只记录“读取指定源文件”，未记录文件发现/选择步骤，模型认为仍需补充发现和过滤，因此选择调整。
- 综合判断准确率 **75%（9/12）**，不能宣称判断边界已经全部通过。

### 3. 迁移是否有实际收益？

- **E3 vs E2**（同判断/规划，仅执行方式不同）：
  - 严格通过均为 12/12
  - 中位耗时 28931.5ms → 20781.7ms（-28.2%）
  - 平均 Tokens 24588.7 → 12944.3（-47.4%）
  - 平均模型调用 5.58 → 2.75（-50.7%）
  - 平均工具调用 7.17 → 6.25
  - 说明 Runtime 真正执行计划避免了 E2 执行阶段的额外模型调用和 Token
- **E3 vs C0**：
  - 严格通过 C0 11/12 → E3 12/12（C0 在负迁移陷阱有 1 次旧 marker 污染）
  - 中位耗时 C0 5270.4ms → E3 20781.7ms（+294%）
  - 平均 Tokens C0 10607.1 → E3 12944.3（+22%）
  - 模型调用 3.67 → 2.75，工具调用 6.92 → 6.25
  - E3 的成本仍主要来自 DeepSeek 判断与规划；相对 C0 尚无端到端耗时/Token 优势

## E3 阶段成本

| 阶段 | 平均耗时 | 平均模型调用 | 平均工具调用 | 平均 Tokens |
|---|---:|---:|---:|---:|
| decision | 2760.1ms | 1.0 | 0 | 3604.5 |
| planning | 13858.6ms | 0.75（reject 跳过） | 0 | 5815.4 |
| execution | 2571.8ms | 1.0（负迁移回退） | 6.25 | 3524.3 |
| verification | ~0ms | 0 | 0 | 0 |

正向任务 Runtime 执行阶段为 70.1ms / 0 模型调用 / 0 Tokens。

## 过程文件

- `scripts/experience-transfer-deepseek-benchmark.mjs`
- `src/core/experience-transfer-benchmark.js`
- `tests/experience-transfer-benchmark.test.mjs`
- 源 Experience seed 证据与 ID 见 `results.json` 的 `seedEvidence` / `sourceExperience`

## 边界

- 源 Experience 仍由真实 DeepSeek seed + 独立验证后整理为 Verified Experience。
- E3 的 Runtime 执行使用生产 `WorkPlanRuntime`/`WorkPlanController` 和 `ToolRuntime`，但实验脚本提供动态参数绑定（`query`/`fromStep`/`path`）；该绑定层尚未产品化。
- 未查到或宣称 CI 已通过；PR #33 未修改、未合并。
