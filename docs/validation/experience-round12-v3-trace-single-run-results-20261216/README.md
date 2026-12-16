# Round 12 v3 检索追踪单轮结果（2026-12-16）

## 测试基线

- 分支：`feat/round12-six-arm-validation`
- 实际运行提交：`67a9c16c00f91bf03c9717495a65120bcfc94aa9`（`67a9c16`）
- fixture 版本：`star-night-repository-v3`
- 运行 ID：`round12:9b57edca-ff43-4c45-a540-a941d68cc91a`
- 运行命令：

```powershell
$env:STARTNIGHT_ROUND12_REPEATS = "1"
npm run round12:run
```

- 规模：15 个任务 × 6 个实验臂 × 1 次重复 = **90 个试次**
- 预检：`requestedModel = servedModel = deepseek-flash`，`fallbackDisabled = true`，`responseMatchesProbe = true`
- 隔离临时 SQLite 数据库；清理状态：`complete`

## 结果汇总

| 实验臂 | 严格通过 | 任务答案正确率 | Gold Experience 命中率 | 中位耗时 (ms) | 平均 Tokens |
|---|---:|---:|---:|---:|---:|
| C0 | 15/15 | 100% | N/A | 20538.831 | 96631.53 |
| C1 | 15/15 | N/A | 15/15（Recall/Precision = 1） | 3.438 | 0 |
| T1 | 15/15 | 100% | 100% (15/15) | 28.415 | 0 |
| T2 | 14/15 | 93.3% | 100% (15/15) | 411.382 | 122.4 |
| T3 | 10/15 | 100% (15/15) | 66.7% (10/15) | 27972.937 | 68948.6 |
| CAPABILITY_ONLY | 15/15 | 100% | N/A | 13.873 | 0 |

## 重点观察

- **T1**：15/15，零模型调用，继续保持确定性执行。
- **T2**：14/15；唯一失败为 `d5-01-round11-evidence` 的 bounded model 输出 token 超限（inputTokens=187 ≤ 512，outputTokens=195 > 64），无输入预算溢出。
- **T3**：
  - 任务答案正确率：15/15（100%）
  - Gold Experience 命中率：10/15（66.7%）
  - 严格联合通过率：10/15（66.7%）
  - 漏命中 5 个：`d2-02-fingerprint-learning`、`d2-03-agent-shadow-hook`、`d3-03-agent-lifecycle`、`d4-02-work-verification`、`d4-03-learning-attribution`
  - `experienceRetrievalDiagnostics.production` 区分两类原因：
    - `d2-02`、`d3-03`：语义匹配阶段未选中 Gold Experience
    - `d2-03`、`d4-02`、`d4-03`：Gold 已进入 selectedIds，但在上下文筛选阶段进入 `contextRejectedIds`，未出现在最终 contextItemIds / presentedIds
- **核心价值对比（T3 vs C0）**：
  - 任务准确率：100% → 100%（无提升）
  - 中位耗时：20539ms → 27973ms（约 +36.2%）
  - 平均 Tokens：96632 → 68949（约 -28.6%）
  - 严格通过率：100% → 66.7%（差距来自 Experience 检索/呈现漏命中）
  - 结论：本轮 T3 答案准确率保持 100% 并节省约 29% Tokens，但耗时增加、经验命中率下降至 66.7%；未启动正式 270 试次。

## 原始结果文件

- `round12_9b57edca-ff43-4c45-a540-a941d68cc91a.json`
