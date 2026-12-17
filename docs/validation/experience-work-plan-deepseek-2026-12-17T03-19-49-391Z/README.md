# Experience-driven WorkPlan DeepSeek 稳定性实验（repeats=3，2026-12-17）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 运行时代码基线：`cf150771784cb42cc02369af8674573cb70d7f58`（`cf15077`）
- 实验运行时的未提交改动：benchmark harness 的 C0/E1 交替执行顺序（本次提交一并提交）；结果 JSON 的 `baselineCommit` 记录为 `cf15077...-dirty`
- fixture：`deepseek-curated-workplan-readonly-v1`
- repeats：3；5 个任务（D1–D5）× 3 次重复 × C0/E1 = **30 条测量记录**
- provider：`deepseek`；请求模型与实际服务模型均为 `deepseek-flash`
- 原始结果：`results.json`

## 实验设计改进

`src/core/experience-work-plan-benchmark.js` 按 case × repeat 交替 C0/E1 执行顺序，并在每条记录中写入：

- `armOrder`
- `armPosition`

顶层写明 `executionOrderStrategy: "alternating_per_case_repeat"`。本次共 15 对测量中，E1 先执行 7 次、后执行 8 次；C0/E1 顺序偏差得到平衡。未修改 Runtime 架构。

## 汇总结果

| 指标 | C0_FULL_AGENT | E1_EXPERIENCE_RUNTIME |
|---|---:|---:|
| 严格通过 | 12/15 (80%) | 15/15 (100%) |
| 中位耗时 | 9059.44ms | 34.365ms |
| 平均总 Tokens | 50319.13 | 0 |
| 平均输入 Tokens | 48398.93 | 0 |
| 平均输出 Tokens | 1920.2 | 0 |
| 平均模型调用 | 5.47 | 0 |
| 平均工具调用 | 10.87 | 3.0 |
| 计划使用率 | 0% | 100% |

## 三个问题

1. **E1 严格通过率**：15/15（100%），零模型调用、零 Tokens，且全部实际使用 WorkPlan。
2. **E1 耗时稳定性与顺序影响**：
   - 15 次均值 34.309ms、中位数 34.365ms、标准差 8.316ms、范围 20.059–49.994ms
   - E1 先执行（7 次）均值 33.991ms；后执行（8 次）均值 34.588ms，差约 0.60ms（1.8%），无明显顺序偏差
   - 按难度中位数从 D1 24.54ms 递增到 D5 47.53ms，主要对应读取步骤 1→5 增加；未见稳定缓存/预热趋势
3. **D1–D5 收益斜率**：
   - Token 节省斜率 +13832.47 Tokens/难度级（输入 +13695.43，输出 +137.03）
   - 时间节省斜率 +330.39ms/难度级
   - 模型调用节省斜率 +0.30/难度级
   - 工具调用节省斜率 -0.67/难度级
   - `savingsGrowWithDifficulty = true`

## 验收门

```json
{
  "qualityGatePassed": true,
  "difficultyBenefitsGrow": true,
  "efficiencyImproved": true
}
```

## 边界

本轮验证真实 DeepSeek seed + 人工规则整理并独立验证 Experience 后的 Runtime 驱动执行，不验证自动经验提取质量；D1–D5 每个难度 3 次重复，时间斜率对单次运行波动仍敏感。
