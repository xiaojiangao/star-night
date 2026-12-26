# WorkPlan DeepSeek 重复性实验（repeats=3，2026-12-18）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 实际运行提交：`f2fb5f06dc57112d8367883f3dedaecad0d17186`（`f2fb5f0`）
- fixture：`deepseek-curated-workplan-readonly-v2`
- 模型：`deepseek-flash`（请求/实际服务模型一致）
- repeats：3；10 个任务 × 3 轮 × C0/E1 = **60 条测量记录**
- 原始结果：`results.json`

## 总体结果

| 指标 | C0_FULL_AGENT | E1_EXPERIENCE_RUNTIME |
|---|---:|---:|
| 严格通过 | 30/30 (100%) | 30/30 (100%) |
| 中位耗时 | 2685.1ms | 34.4ms |
| 平均 Tokens | 11528.1 | 0 |
| 平均输入 Tokens | 10849.1 | 0 |
| 平均输出 Tokens | 679.0 | 0 |
| 平均模型调用 | 2.03 | 0 |
| 平均工具调用 | 3.03 | 3.00 |
| 计划使用率 | 0% | 100% |

E1 在全部 3 轮中均稳定执行 Verified Experience，零模型调用、零 Tokens、计划使用率 100%。

## 分难度结果

| 难度 | C0/E1 通过 | C0 中位耗时 | E1 中位耗时 | C0 平均 Tokens | E1 Tokens | C0 模型/工具 | E1 模型/工具 |
|---|---:|---:|---:|---:|---:|---:|---:|
| D1 | 6/6, 6/6 | 2532.0ms | 26.8ms | 4388.3 | 0 | 2.17 / 1.17 | 0 / 1 |
| D2 | 6/6, 6/6 | 2608.4ms | 24.4ms | 6283.2 | 0 | 2.00 / 2.00 | 0 / 2 |
| D3 | 6/6, 6/6 | 2897.5ms | 33.4ms | 10085.8 | 0 | 2.00 / 3.00 | 0 / 3 |
| D4 | 6/6, 6/6 | 2730.4ms | 38.4ms | 15110.5 | 0 | 2.00 / 4.00 | 0 / 4 |
| D5 | 6/6, 6/6 | 3349.6ms | 46.4ms | 21772.5 | 0 | 2.00 / 5.00 | 0 / 5 |

## 难度收益斜率

- Token 节省斜率：+4359.57 Tokens/难度级（输入 +4286.5，输出 +73.07）
- 时间节省斜率：+170.41ms/难度级
- 模型调用节省斜率：-0.033/难度级（D1 有一轮 C0 模型调用为 3 次，其余为 2）
- 工具调用节省斜率：-0.033/难度级（D1 有一轮 C0 工具调用为 2 次，其余一致）
- `savingsGrowWithDifficulty = true`

## Seed 成本（单独记录）

- 10 个真实 seed 任务全部通过
- 20 次模型调用、30 次工具调用、115229 Tokens（输入 107653，输出 7576）

## 验收门

```json
{
  "qualityGatePassed": true,
  "difficultyBenefitsGrow": true,
  "efficiencyImproved": true
}
```

## 边界

本轮验证的是已有 Verified Experience 的计划执行收益与重复稳定性，不是自动经验提取质量，也不测文件发现能力；seed 成本与 60 条测量试次分开记录。
