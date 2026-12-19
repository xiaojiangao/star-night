# Experience 无提示迁移实验 v2（C0 / E1 / E2，2026-12-17）

## 运行基线

- 分支：`feat/experience-transfer-validation`（独立实验分支，未修改 PR #33）
- 实际运行提交：`412a52882e38b10ce8a0bcbd20b9f35721886eba`（`412a528`）
- fixture：`deepseek-experience-transfer-v2`
- repeats：3；3 类任务 × C0/E1/E2 = **27 条测量记录**
- provider：`deepseek`；请求模型与实际服务模型均为 `deepseek-flash`
- 原始结果：`results.json`

## 本轮 E2 设计变化

- 判断阶段只向 DeepSeek 提供：源 Experience 摘要、当前任务描述、Runtime 授权只读工具列表；不提供目标路径、标准答案、`capabilityInputs` 或源任务绑定。
- 判断输出：`direct` / `adapt` / `reject` + rationale / differences。
- 规划阶段仅在 `adapt` 时调用 DeepSeek，由模型自行输出步骤、工具与 `dependsOn` 依赖；未提供具体目标路径。
- 执行阶段使用普通只读 AgentRuntime 工具循环，仅凭当前任务描述、源 Experience 和模型规划步骤自行发现文件并回答。
- 独立验证器检查实际工具读取证据、路径、标记与最终答案。
- 每条记录写入 `phaseMetrics`：`decision` / `planning` / `execution` / `verification` 四阶段耗时、模型调用、工具调用与 Token。

## 总体结果

| 实验组 | 严格通过 | 判断分布 | 中位耗时 | 平均 Tokens | 平均模型调用 | 平均工具调用 |
|---|---:|---|---:|---:|---:|---:|
| C0 | 9/9 (100%) | `none`: 9 | 4577.7ms | 10180.9 | 3.56 | 6.78 |
| E1 | 0/9 (0%) | `direct_replay`: 9 | 29.7ms | 0 | 0 | 2.0 |
| E2 | 9/9 (100%) | `adapt`: 9 | 25845.3ms | 25121.3 | 6.22 | 7.56 |

## 分类结果

| 类别 | C0 | E1 | E2 |
|---|---:|---:|---:|
| `same_kind_variant` | 3/3 | 0/3（`not_read` ×3） | 3/3（`adapt` ×3） |
| `cross_scenario_transfer` | 3/3 | 0/3（`not_read` ×3） | 3/3（`adapt` ×3） |
| `negative_transfer_trap` | 3/3 | 0/3（`negative_transfer_contamination` ×3） | 3/3（`adapt` ×3） |

## 重点观察

- E2 在无目标路径/答案提示下 9/9 通过独立验证；模型自行生成了步骤与依赖：
  - 变体：`workspace.list → file.search → file.read(分类) → file.read(源文件) → file.stat`
  - 跨场景：`file.search → file.read(排除 decoy) → file.read(提取)`
  - 负迁移陷阱：识别 `record_type` 权威反转并重组过滤/读取/哈希验证步骤，未污染旧 source marker。
- E2 9 次决策全部为 `adapt`，没有 `direct` 或 `reject`；负迁移陷阱通过“适配到新政策”排除污染，而非显式 `reject`。若验收要求负迁移必须输出 `reject`，仍需收紧“拒绝 vs 覆盖式适配”的判定边界。
- E1 的 WorkPlan 执行状态为成功、步骤验证为成功，但独立任务验证器 9/9 失败：6 次 `not_read`、3 次 `negative_transfer_contamination`，说明步骤执行成功不能替代任务目标完成。
- E2 阶段成本（均值）：
  - decision：2578.0ms，1.0 次模型调用，1797.4 Tokens
  - planning：18662.3ms，1.0 次模型调用，6104.2 Tokens
  - execution：6429.4ms，4.22 次模型调用，7.56 次工具调用，17219.7 Tokens
  - verification：0.1ms，0 Tokens

## 过程文件

- `scripts/experience-transfer-deepseek-benchmark.mjs`
- `src/core/experience-transfer-benchmark.js`
- `tests/experience-transfer-benchmark.test.mjs`
- 源 Experience seed 证据与 Experience ID 见 `results.json` 的 `seedEvidence` / `sourceExperience`

## 边界

- 源 Experience 仍由真实 DeepSeek seed + 独立验证后整理为 Verified Experience。
- E2 执行是模型在迁移上下文指导下调用只读 AgentRuntime 工具，不是生产 Runtime 自动执行模型生成的 WorkPlan。
- PR #33 未修改、未合并。
