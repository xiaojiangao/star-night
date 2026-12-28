# 两类任务家族 WorkPlan DeepSeek 基准结果（2026-12-17）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 运行时代码基线：`e84f3b8e83a1b9cf2ada8e6479f50b00590aeb79`（`e84f3b8`）
- 实验运行时的未提交改动：C0 taskContext 隔离、失败类型归因、第二任务家族与 per-family 汇总（本次提交一并提交）；结果 JSON 的 `baselineCommit` 记录为 `e84f3b8...-dirty`
- fixture：`deepseek-curated-workplan-readonly-v2`
- repeats：1
- 规模：2 个任务家族 × D1–D5 × C0/E1 = 10 个任务、**20 条测量记录**
- provider：`deepseek`；请求模型与实际服务模型均为 `deepseek-flash`
- 原始结果：`results.json`

## 本轮实验改进

1. **C0 task context 完全隔离**：仅 `treatment=true` 时传入 `workPlanTaskContext`；C0 与 seed 不再接收 `capabilityInputs` / 路径 manifest。
2. **失败类型归因**：记录 `failureType`（`tool_error` / `not_read` / `incomplete_read` / `answer_hallucination`）和 `failureDetails`，并在 summary / byDifficulty 汇总 `failureTypes`。
3. **新增第二任务家族 `code-symbol-audit`**：使用 `file.search` → `file.read` 复合计划，与 `multi-file-evidence-read` 的纯读取序列不同；D1–D5 同样增加源文件与 decoy 数量。
4. **per-family 汇总**：新增 `byFamily`，分别计算两个家族的汇总、难度收益与失败类型。

## 总结果

| 指标 | C0_FULL_AGENT | E1_EXPERIENCE_RUNTIME |
|---|---:|---:|
| 严格通过 | 8/10 (80%) | 10/10 (100%) |
| 失败类型 | `incomplete_read`: 2 | 无 |
| 中位耗时 | 6914.7ms | 45.7ms |
| 平均 Tokens | 38915.2 | 0 |
| 平均模型调用 | 5.0 | 0 |
| 平均工具调用 | 9.7 | 3.5 |
| 计划使用率 | 0% | 100% |

## 分家族结果

| 家族 | 臂 | 严格通过 | 失败类型 | 中位耗时 | 平均 Tokens | 平均工具调用 |
|---|---|---:|---|---:|---:|---:|
| `multi-file-evidence-read` | C0 | 4/5 | `incomplete_read`: 1 | 6032.0ms | 44901.6 | 10.2 |
| `multi-file-evidence-read` | E1 | 5/5 | 无 | 32.8ms | 0 | 3.0 |
| `code-symbol-audit` | C0 | 4/5 | `incomplete_read`: 1 | 6926.0ms | 32928.8 | 9.2 |
| `code-symbol-audit` | E1 | 5/5 | 无 | 62.6ms | 0 | 4.0 |

### 分家族难度收益斜率

- `multi-file-evidence-read`：
  - Token 节省斜率 +16813.6 / 难度级
  - 时间节省斜率 +1226.9ms / 难度级
  - 模型调用节省斜率 +0.6 / 难度级
  - 工具调用节省斜率 -1.4 / 难度级
- `code-symbol-audit`：
  - Token 节省斜率 +5134.5 / 难度级
  - 时间节省斜率 +692.6ms / 难度级
  - 模型调用节省斜率 -0.2 / 难度级
  - 工具调用节省斜率 +0.1 / 难度级
- 总体：Token +10974.1、时间 +959.8ms、模型调用 +0.2、工具调用 -0.65

## 失败归因

- 本轮 C0 的 2 次失败均为 `incomplete_read`
- 无 `tool_error`、无 `not_read`、无 `answer_hallucination`
- `work-plan-d2`：`docs/evidence/d2/item-02.md` 读取内容未满足校验条件
- `symbol-audit-d5`：5 个 `src/flags/d5/flag-0*.js` 读取内容未包含完整目标符号/标记，但答案包含相应项

## 验收门

```json
{
  "qualityGatePassed": true,
  "difficultyBenefitsGrow": true,
  "efficiencyImproved": true
}
```

## 边界与注意事项

- 第二家族 E1 5/5、零模型调用、零 Tokens，说明受控 Runtime 能执行不同的只读计划模式；但 seed Experience 仍由真实 DeepSeek seed + 人工规则整理并独立验证产生，未验证自动经验提取或同一 Experience 跨不同任务模式的直接迁移。
- 每个难度仅 1 次重复；`code-symbol-audit` E1 D5 单次耗时约 1020ms，明显高于同家族其他难度，需要后续重复确认。
- 不能宣称所有效率维度均随难度增长：总体和第一家族工具调用节省斜率为负，第二家族模型调用节省斜率为负。
