# Experience-driven WorkPlan DeepSeek benchmark result（2026-12-17）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 实际运行提交：`e1509b924a64bfd660d8d7dc1d7f1a75d893ce25`（`e1509b9`）
- fixture：`deepseek-curated-workplan-readonly-v1`
- repeats：1（5 个任务 D1–D5，每任务 C0/E1 各 1 次，共 10 条 measured records）
- provider：`deepseek`；请求模型与实际服务模型均为 `deepseek-flash`
- 原始结果：`results.json`

## 汇总结果

| 指标 | C0_FULL_AGENT | E1_EXPERIENCE_RUNTIME |
|---|---:|---:|
| 严格通过 | 5/5 (100%) | 5/5 (100%) |
| 中位耗时 | 7866.267ms | 35.155ms |
| 平均总 Tokens | 44468 | 0 |
| 平均输入 Tokens | 42554 | 0 |
| 平均输出 Tokens | 1914 | 0 |
| 平均模型调用 | 5.2 | 0 |
| 平均工具调用 | 12.6 | 3.0 |
| 计划使用率 | 0% | 100% |

## 分难度

| 难度 | C0 Tokens | C0 中位耗时 | C0 模型/工具调用 | E1 Tokens | E1 中位耗时 | E1 模型/工具调用 |
|---|---:|---:|---:|---:|---:|---:|
| D1 | 15626 | 5334.087ms | 4 / 15 | 0 | 29.715ms | 0 / 1 |
| D2 | 37832 | 7976.473ms | 5 / 10 | 0 | 22.635ms | 0 / 2 |
| D3 | 23286 | 7282.283ms | 4 / 11 | 0 | 35.155ms | 0 / 3 |
| D4 | 42713 | 7866.267ms | 5 / 9 | 0 | 54.556ms | 0 / 4 |
| D5 | 102883 | 16188.31ms | 8 / 18 | 0 | 44.285ms | 0 / 5 |

## 难度收益斜率

- `tokenSavingsSlope`: 17939.5 Tokens / 难度级（input 17515.5，output 424）
- `timeSavingsSlopeMs`: 2153.7179ms / 难度级
- `modelCallSavingsSlope`: 0.8 / 难度级
- `toolCallSavingsSlope`: -0.5 / 难度级
- `savingsGrowWithDifficulty`: true

## 验收门

```json
{
  "qualityGatePassed": true,
  "difficultyBenefitsGrow": true,
  "efficiencyImproved": true
}
```

## Seed 成本（独立于测量试次）

- 5 个真实 DeepSeek seed 全部通过独立验证
- 合计 22 次模型调用、46 次工具调用、156,824 Tokens，重试 0 次
- 每个 seed 的 `sourceEpisodeId`、`experienceId` 与证据数记录在 `results.json` 的 `seedEvidence`

## 边界

本轮验证的是真实 DeepSeek seed + 人工规则整理并独立验证 Experience 后的 Runtime 驱动执行，不是自动经验提取质量；每个难度 1 次重复，斜率属于单轮结果。
