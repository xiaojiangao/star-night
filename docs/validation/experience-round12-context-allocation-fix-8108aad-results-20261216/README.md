# Round 12 上下文分配与语义匹配更新验证结果（2026-12-16）

## 测试基线

- 分支：`fix/round12-experience-context-allocation`
- 实际运行提交：`8108aad524718aec2862c421766435eeca25b688`（`8108aad`）
- fixture 版本：`star-night-repository-v3`
- 运行 ID：`round12:98b790f9-2b5c-4467-8dbd-f23818047ec2`
- 规模：15 个任务 × 6 个实验臂 × 1 次重复 = **90 个试次**
- 运行命令：`STARTNIGHT_ROUND12_REPEATS=1 npm run round12:run`（本提交已允许 fix 分支通过标准 runner）
- 预检：`requestedModel = servedModel = deepseek-flash`，`fallbackDisabled = true`，`responseMatchesProbe = true`
- 清理状态：`complete`

## 结果汇总

| 实验臂 | 严格通过 | 任务答案正确率 | Gold Experience 命中率 | 中位耗时 (ms) | 平均 Tokens |
|---|---:|---:|---:|---:|---:|
| C0 | 15/15 | 100% | N/A | 17615.467 | 74107.2 |
| C1 | 15/15 | N/A | 15/15（Recall/Precision = 1） | 3.15 | 0 |
| T1 | 15/15 | 100% | 100% (15/15) | 29.025 | 0 |
| T2 | 14/15 | 93.3% | 100% (15/15) | 347.118 | 122.2 |
| T3 | 14/15 | 100% (15/15) | 93.3% (14/15) | 30814.95 | 70347.8 |
| CAPABILITY_ONLY | 15/15 | 100% | N/A | 15.953 | 0 |

## 重点核对

1. **d4-02**
   - `selectedIds`: `[9a2e5d30…, dd43a1a5…（D4 Gold）]`
   - `contextItemIds`: `[9a2e5d30…, dd43a1a5…]`
   - `contextRejectedIds`: `[]`
   - `presentedIds`: `[9a2e5d30…, dd43a1a5…]`
   - `passed=true`、`taskCorrect=true`、`experienceMatch=true`，Gold 保留在最终上下文中。

2. **上下文预算与高优先级经验**
   - 本轮 T3 无 Gold 经验在 `selectedIds → contextItemIds` 阶段被拒绝。
   - `d3-03` 的唯一 `contextRejectedIds` 为非 Gold 的 D1 经验 `9a2e5d30…`；Gold 未进入 `selectedIds` 的原因是语义匹配阶段问题。

3. **d3-03 语义匹配问题仍在**
   - `lexicalCandidateIds` 和 `fingerprintMatchedIds` 均包含 D3 Gold `d5b2abeb…`.
   - 语义匹配仍将 Gold 判为 `reference`（relevance 0.4 / applicability 0.34），未进入 `selectedIds`。
   - 最终 `selectedIds` 为 `dd43a1a5…`（D4）、`cd781926…`（D2）、`9a2e5d30…`（D1）；`presentedIds` 为 `[dd43a1a5…, cd781926…]`。
   - `taskCorrect=true`、`experienceMatch=false`、`passed=false`。指纹证据加入语义匹配后，该独立问题仍未解决。

## 失败分布

- T2：1 次输出 token 超限（无输入预算溢出）
  - `d5-01-round11-evidence`：input 187 ≤ 512，output 198 > 64
- T3：仅 `d3-03-agent-lifecycle` 因语义匹配未选中 Gold 未通过严格联合校验。

## 核心价值对比（T3 vs C0）

- 任务准确率：100% vs 100%（无提升）
- 中位耗时：17615ms → 30815ms（约 +74.9%）
- 平均 Tokens：74107 → 70348（约 -5.1%）
- 严格通过率：100% → 93.3%（差距仅来自 d3-03 语义匹配）

## 原始结果文件

- `round12_98b790f9-2b5c-4467-8dbd-f23818047ec2.json`
