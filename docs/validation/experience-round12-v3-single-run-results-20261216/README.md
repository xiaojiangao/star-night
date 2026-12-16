# Round 12 v3 单轮真实链路结果（2026-12-16）

## 测试基线

- 分支：`feat/round12-six-arm-validation`
- 实际运行提交：`c4b1aa3838d73482e696df37adaab146fa54f293`（`c4b1aa3`）
- fixture 版本：`star-night-repository-v3`
- 运行 ID：`round12:54ddd9b8-31e6-4fe7-b101-8c5ba52e784e`
- 运行命令：

```powershell
$env:STARTNIGHT_ROUND12_REPEATS = "1"
npm run round12:run
```

- 规模：15 个任务 × 6 个实验臂 × 1 次重复 = **90 个试次**
- 真实本地 StarNight 服务 + 本机安全存储的 DeepSeek Provider 配置
- 预检：`requestedModel = servedModel = deepseek-flash`，`fallbackDisabled = true`，`responseMatchesProbe = true`
- 隔离临时 SQLite 数据库；清理状态：`complete`

## 结果汇总

| 实验臂 | 严格通过 | 任务答案正确率 | Gold Experience 命中率 | 中位耗时 (ms) | 平均 Tokens | 平均模型调用 | 平均工具调用 |
|---|---:|---:|---:|---:|---:|---:|---:|
| C0 | 15/15 | 100% | N/A | 17308.968 | 80548.8 | 6.2 | 10.07 |
| C1 | 15/15 | N/A | 15/15（Recall/Precision = 1） | 2.455 | 0 | 0 | 0 |
| T1 | 15/15 | 100% | 100% (15/15) | 27.978 | 0 | 0 | 2.0 |
| T2 | 13/15 | 86.7% | 100% (15/15) | 389.725 | 127.53 | 0.6 | 1.87 |
| T3 | 13/15 | 100% (15/15) | 86.7% (13/15) | 27948.832 | 63681.07 | 6.6 | 8.27 |
| CAPABILITY_ONLY | 15/15 | 100% | N/A | 14.348 | 0 | 0 | 2.0 |

## 重点观察

- **T1**：恢复 100%（15/15），零模型调用；上一轮 `d1-01-package-runtime` 答案缺少 `0.1.0` 的问题已修复。
- **T2**：不再出现输入预算溢出；2 次失败均为 bounded model 输出 token 超限：
  - `d3-03-agent-lifecycle`：inputTokens=153（≤512），outputTokens=87（>64）
  - `d5-01-round11-evidence`：inputTokens=187（≤512），outputTokens=237（>64）
  - 两次均命中 Gold Experience，served model 为 `deepseek-flash`。
- **T3**：
  - 任务答案正确：15/15（100%）
  - Gold Experience 命中：13/15（86.7%）
  - 严格联合通过：13/15（86.7%）
  - 漏命中 2 次：`d3-03-agent-lifecycle`、`d4-03-learning-attribution`
  - 诊断显示两次任务答案均正确，问题在检索/呈现阶段：`experienceRetrievalDiagnostics` 中 lexical 候选、fingerprint matched 与最终 presented Gold 不一致。
- **核心价值对比（T3 vs C0）**：
  - 任务准确率：100% → 100%（无提升，C0 已处于天花板）
  - 中位耗时：17309ms → 27949ms（增加约 61.5%）
  - 平均 Tokens：80549 → 63681（减少约 20.9%）
  - 严格通过率：100% → 86.7%（差距来自 Experience 检索/呈现漏命中）
  - 结论：本轮 T3 准确率追平 C0 并节省约 21% Tokens，但耗时更长、Experience 命中率未达 100%；未启动正式 270 试次。

## 原始结果文件

- `round12_54ddd9b8-31e6-4fe7-b101-8c5ba52e784e.json`
