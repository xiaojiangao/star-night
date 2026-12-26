# WorkPlan DeepSeek 基准结果（2026-12-18）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 实际运行提交：`610fddae4ee3f7abbb614838f9c07278930ff2ed`（`610fdda`）
- fixture：`deepseek-curated-workplan-readonly-v2`
- 模型：`deepseek-flash`（请求/实际服务模型一致）
- repeats：1；10 个任务 × C0/E1 = 20 条测量记录
- 原始结果：`results.json`

## 总体结果

| 指标 | C0_FULL_AGENT | E1_EXPERIENCE_RUNTIME |
|---|---:|---:|
| 严格通过 | 10/10 (100%) | 10/10 (100%) |
| 中位耗时 | 3451.6ms | 32.7ms |
| 平均 Tokens | 11429.1 | 0 |
| 平均输入 Tokens | 10757.1 | 0 |
| 平均输出 Tokens | 672.0 | 0 |
| 平均模型调用 | 2.0 | 0 |
| 平均工具调用 | 3.0 | 3.0 |
| 计划使用率 | 0% | 100% |

## 分难度结果

| 难度 | C0/E1 通过 | C0 中位耗时 | E1 中位耗时 | C0 Tokens | E1 Tokens | C0 模型/工具 | E1 模型/工具 |
|---|---:|---:|---:|---:|---:|---:|---:|
| D1 | 2/2, 2/2 | 2732.3ms | 23.3ms | 3818.0 | 0 | 2 / 1 | 0 / 1 |
| D2 | 2/2, 2/2 | 2478.2ms | 29.8ms | 6197.0 | 0 | 2 / 2 | 0 / 2 |
| D3 | 2/2, 2/2 | 3068.6ms | 32.7ms | 10191.5 | 0 | 2 / 3 | 0 / 3 |
| D4 | 2/2, 2/2 | 3046.0ms | 36.5ms | 15247.5 | 0 | 2 / 4 | 0 / 4 |
| D5 | 2/2, 2/2 | 4093.0ms | 44.3ms | 21691.5 | 0 | 2 / 5 | 0 / 5 |

## 难度收益斜率

- Token 节省斜率：+4479.75 Tokens/难度级（输入 +4371.7，输出 +108.05）
- 时间节省斜率：+324.06ms/难度级
- 模型调用节省斜率：0
- 工具调用节省斜率：0
- `savingsGrowWithDifficulty = true`

## Seed 成本（单独记录）

- 10 个真实 seed 任务全部通过
- 20 次模型调用、30 次工具调用、113555 Tokens（输入 107580，输出 5975）

## 验收门

```json
{
  "qualityGatePassed": true,
  "difficultyBenefitsGrow": true,
  "efficiencyImproved": true
}
```

## 边界

本轮验证的是已有 Verified Experience 的计划执行收益，不是自动经验提取质量，也不测文件发现能力；seed 成本与测量试次分开记录。
