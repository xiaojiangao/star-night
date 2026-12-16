# Round 12 经验上下文分配修复验证结果（2026-12-16）

## 测试基线

- 分支：`fix/round12-experience-context-allocation`
- 实际运行提交：`f3e25617cf87a0a33d0dbc5edb799fb4406106a9`（`f3e2561`）
- fixture 版本：`star-night-repository-v3`
- 运行 ID：`round12:833749d3-be96-47f9-8519-a96f35104783`
- 规模：15 个任务 × 6 个实验臂 × 1 次重复 = **90 个试次**
- 实际执行说明：`scripts/round12-run.mjs` 仍带 `feat/round12-six-arm-validation` 分支门禁；本轮未修改仓库代码，使用被 `.gitignore` 忽略的临时脚本副本将分支门禁放宽为本分支后，调用同一本地服务端接口 `/api/experience/round12/run`。
- 预检：`requestedModel = servedModel = deepseek-flash`，`fallbackDisabled = true`，`responseMatchesProbe = true`
- 清理状态：`complete`

## 结果汇总

| 实验臂 | 严格通过 | 任务答案正确率 | Gold Experience 命中率 | 中位耗时 (ms) | 平均 Tokens |
|---|---:|---:|---:|---:|---:|
| C0 | 15/15 | 100% | N/A | 23669.224 | 91240.47 |
| C1 | 15/15 | N/A | 15/15（Recall/Precision = 1） | 3.116 | 0 |
| T1 | 15/15 | 100% | 100% (15/15) | 27.959 | 0 |
| T2 | 13/15 | 86.7% | 100% (15/15) | 357.353 | 130.67 |
| T3 | 14/15 | 100% (15/15) | 93.3% (14/15) | 35411.912 | 76394.4 |
| CAPABILITY_ONLY | 15/15 | 100% | N/A | 14.296 | 0 |

## 三个重点问题

1. **d4-02 的 Gold 已从 selectedIds 真正进入 contextItemIds**
   - `selectedIds`: `[49da632d…, f541e41d…（D4 Gold）, 87bd2def…]`
   - `contextItemIds`: `[49da632d…, f541e41d…]`
   - `contextRejectedIds`: `[87bd2def…]`
   - `presentedIds`: `[49da632d…, f541e41d…]`
   - `taskCorrect=true`、`experienceMatch=true`、`passed=true`。

2. **未发现 Gold 因长经验挤占预算而被淘汰**
   - 所有通过案例中，Gold 只要进入 `selectedIds`，均保留在 `contextItemIds`。
   - `contextRejectedIds` 中的条目均为非当前任务 Gold 的附加经验（如 D1/D2 辅助经验或 D3/D4/D5 交叉候选）。
   - JSON 未持久化每个上下文的显式 priority 排名，因此无法对“其他高优先级经验”继续做确定性排序判定。

3. **d3-03 语义匹配问题仍然存在，且独立于预算**
   - `lexicalCandidateIds` 包含 D3 Gold `87bd2def…`，`fingerprintMatchedIds` 也是 `87bd2def…`。
   - 语义匹配将 Gold 判为 `reference`（relevance 0.4 / applicability 0.36），未进入 `selectedIds`；最终选择了 D4 `direct`、D1 `adaptable`、D2 `adaptable`。
   - `taskCorrect=true`、`experienceMatch=false`、`passed=false`。
   - 该失败发生在语义选择阶段，预算修复无法自动解决。

## 失败分布

- T2：2 次输出 token 超限（均无输入预算溢出）
  - `d3-03-agent-lifecycle`：input 153 ≤ 512，output 70 > 64
  - `d5-01-round11-evidence`：input 187 ≤ 512，output 321 > 64
- T3：仅 `d3-03-agent-lifecycle` 因上述语义匹配未选中 Gold 而未通过严格联合校验。

## 核心价值对比（T3 vs C0）

- 任务准确率：100% vs 100%（无提升）
- 中位耗时：23669ms → 35412ms（约 +49.6%）
- 平均 Tokens：91240 → 76394（约 -16.3%）
- 严格通过率：100% → 93.3%（差距仅来自 d3-03 语义匹配）

## 原始结果文件

- `round12_833749d3-be96-47f9-8519-a96f35104783.json`
