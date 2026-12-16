# Round 12 v2 单轮真实链路结果（2026-12-16）

## 测试基线

- 分支：`feat/round12-six-arm-validation`
- 实际运行提交：`cec74b07d6b93f71dd078b14e566dbab60db4f8e`（`cec74b0`）
- fixture 版本：`star-night-repository-v2`
- 运行 ID：`round12:73614ed6-2cf0-4d1b-b51a-8b043aa93dd7`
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
| C0 | 15/15 | 100% | N/A | 19714.101 | 80844.27 | 6.6 | 9.93 |
| C1 | 15/15 | N/A | 15/15（Recall/Precision = 1） | 3.003 | 0 | 0 | 0 |
| T1 | 14/15 | 93.3% | 100% (15/15) | 28.574 | 0 | 0 | 2.0 |
| T2 | 12/15 | 80.0% | 100% (15/15) | 412.571 | 82.93 | 0.6 | 1.87 |
| T3 | 10/15 | 93.3% (14/15) | 73.3% (11/15) | 31833.083 | 67120 | 6.47 | 8.6 |
| CAPABILITY_ONLY | 14/15 | 93.3% | N/A | 15.127 | 0 | 0 | 2.0 |

## 重点观察

- **T1**：14/15，未保持 100%。唯一失败是 `d1-01-package-runtime`，经验命中与工具执行成功，但回答缺少最终校验要求的版本号 `0.1.0`；同样失败也出现在 T2 和 CAPABILITY_ONLY，属于 package 任务回答/校验预期问题。
- **T2**：输入预算溢出已消除，本轮没有 `input budget exceeded`；仍有 2 次 `bounded_model_token_limit_violation`（`d3-03-agent-lifecycle`、`d5-01-round11-evidence`），另有 1 次为 `d1-01` 缺少 `0.1.0`。
- **T3**：
  - 任务答案正确：14/15（93.3%）
  - Gold Experience 命中：11/15（73.3%）
  - 严格联合通过：10/15（66.7%）
  - 4 次任务正确但经验未命中：`d2-02`、`d3-03`、`d4-02`、`d5-02`
  - 1 次任务错误且 `max_tool_calls`：`d5-03`
- **核心价值对比（T3 vs C0）**：
  - 任务准确率：100% → 93.3%（下降约 6.7 个百分点）
  - 中位耗时：19714ms → 31833ms（增加约 61.5%）
  - 平均 Tokens：80844 → 67120（减少约 17.0%）
  - 结论：本轮 T3 仅体现 Token 节省，准确率与耗时未改善；未启动正式 270 试次。

## 原始结果文件

- `round12_73614ed6-2cf0-4d1b-b51a-8b043aa93dd7.json`
