# Round 12 v3 重复单轮结果（2026-12-16）

## 测试基线

- 分支：`feat/round12-six-arm-validation`
- 实际运行提交：`b35f3170e9b85945c52f745000715b5179808250`（`b35f317`）
- fixture 版本：`star-night-repository-v3`
- 运行 ID：`round12:885f9e11-e1bb-42e2-b50a-89a6899e5fc9`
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
| C0 | 15/15 | 100% | N/A | 19639.39 | 92305.47 |
| C1 | 15/15 | N/A | 15/15（Recall/Precision = 1） | 2.786 | 0 |
| T1 | 15/15 | 100% | 100% (15/15) | 29.032 | 0 |
| T2 | 13/15 | 86.7% | 100% (15/15) | 384.658 | 127.33 |
| T3 | 13/15 | 100% (15/15) | 86.7% (13/15) | 28681.557 | 67125.6 |
| CAPABILITY_ONLY | 15/15 | 100% | N/A | 14.219 | 0 |

## 观察

- **T1**：15/15，零模型调用。
- **T2**：2 次失败均为 bounded model 输出 token 超限：
  - `d3-03-agent-lifecycle`：inputTokens=153 ≤ 512，outputTokens=66 > 64
  - `d5-01-round11-evidence`：inputTokens=187 ≤ 512，outputTokens=250 > 64
  - 无输入预算溢出。
- **T3**：
  - 任务答案正确率 15/15（100%）
  - Gold Experience 命中率 13/15（86.7%）
  - 漏命中 2 个：
    - `d3-03-agent-lifecycle`：语义匹配未选中 Gold
    - `d4-02-work-verification`：Gold 进入 selectedIds 后在上下文筛选阶段进入 `contextRejectedIds`
- **核心价值对比（T3 vs C0）**：
  - 任务准确率：100% vs 100%，无提升
  - 中位耗时：19639ms → 28682ms（约 +46.0%）
  - 平均 Tokens：92305 → 67126（约 -27.3%）
  - 严格通过率：100% → 86.7%
- **两次运行基线不同**：上一份原始 JSON（`round12_9b57edca-ff43-4c45-a540-a941d68cc91a.json`）的实际运行提交是 `67a9c16`，本轮原始 JSON 的实际运行提交是 `b35f317`。`b35f317` 相对 `67a9c16` 只新增了文档证据目录，未修改运行代码，但两者是不同的 Git 提交；T3 命中率 66.7%（10/15）与 86.7%（13/15）的差异仅作观察，不严格归因为“同代码运行间波动”。

## 原始结果文件

- `round12_885f9e11-e1bb-42e2-b50a-89a6899e5fc9.json`
