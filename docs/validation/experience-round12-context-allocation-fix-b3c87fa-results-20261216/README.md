# Round 12 上下文分配与语义匹配复验结果（2026-12-16）

## 测试基线

- 分支：`fix/round12-experience-context-allocation`
- 实际运行提交：`b3c87fa06743d1132da4307308801e431f75e929`（`b3c87fa`）
- fixture 版本：`star-night-repository-v3`
- 运行 ID：`round12:d46e1ef2-dfd0-466a-8b6e-b6421994c643`
- 规模：15 个任务 × 6 个实验臂 × 1 次重复 = **90 个试次**
- 运行命令：`STARTNIGHT_ROUND12_REPEATS=1 npm run round12:run`
- 预检：`requestedModel = servedModel = deepseek-flash`，`fallbackDisabled = true`，`responseMatchesProbe = true`（99 + 34 = 133 tokens，345.442ms）
- 模型身份：全部试次 `servedModels = deepseek-flash`
- 清理状态：`complete`

## 结果汇总

| 实验臂 | 严格通过 | 任务答案正确率 | Gold Experience 命中率 | 中位耗时 (ms) | 平均 Tokens |
|---|---:|---:|---:|---:|---:|
| C0 | 15/15 | 100% | N/A | 22820.568 | 98197.8 |
| C1 | 15/15 | N/A | 15/15（Recall/Precision = 1） | 1.865 | 0 |
| T1 | 15/15 | 100% | 100% (15/15) | 18.746 | 0 |
| T2 | 14/15 | 93.3% | 100% (15/15) | 414.004 | 122.7 |
| T3 | 14/15 | 100% (15/15) | 93.3% (14/15) | 38212.149 | 71073.1 |
| CAPABILITY_ONLY | 15/15 | 100% | N/A | 8.419 | 0 |

## 重点核对

1. **d3-03-agent-lifecycle：结构化 fingerprint 仍未帮助语义匹配识别可迁移机制**
   - `lexicalCandidateIds` 和 `fingerprintMatchedIds` 均包含 D3 Gold `edbd855f…`。
   - 语义匹配仍将 Gold 判为 `reference`（relevance 0.5 / applicability 0.42），理由是 Gold 的核心机制是 EEP/Capability 参数绑定与独立验证，而非 Episode reconstruction 和 Experience learning scheduling。
   - Gold 进入 `selectedIds` 但排序靠后，在上下文预算阶段出现在 `contextRejectedIds`；最终 `contextItemIds` / `presentedIds` 为非 Gold 的 D1 `eedf72be…`（adaptable 0.88/0.82）和 D4 `c9e86b5f…`（adaptable 0.86/0.78）。
   - `taskCorrect=true`、`experienceMatch=false`、`passed=false`。根因与上一轮一致：语义判定不认可 D3 Gold，任务标签与 Gold 机制错配未解决。

2. **其余 14 个 Gold：全部进入生产上下文**
   - 14/15 的 Gold 均完成 `selectedIds → contextItemIds → presentedIds → experienceIdsUsed`，没有 Gold 在上下文预算阶段被拒绝。
   - 仅 `d3-03-agent-lifecycle` 的 Gold 未进入生产上下文。

3. **错误迁移**
   - T3 任务答案正确率 15/15，没有出现任务答案错误。
   - 12/15 个 T3 试次在生产上下文中携带了非 Gold 经验（仅 `d1-01`、`d1-03`、`d5-01` 只包含 Gold）。
   - 当前 fixture 仍没有 negative-transfer / 误导性经验陷阱用例，verifier 只检查 Gold 是否被使用，不惩罚额外非 Gold 经验；因此只能确认“未造成任务答案错误”，不能确认“无误迁移风险”。

4. **准确率 / 耗时 / Tokens（T3 vs C0）**
   - 任务准确率：100% vs 100%（无提升）
   - 严格通过率：100% → 93.3%（差距仅来自 `d3-03` Gold 未命中）
   - 中位耗时：22820.568ms → 38212.149ms（约 +67.4%）
   - 平均耗时：19414.54ms → 38311.375ms（约 +97.3%）
   - 平均 Tokens：98197.8 → 71073.1（约 -27.6%）
   - 中位 Tokens：121924 → 59913（约 -50.9%）

## 失败分布

- T2：`d5-01-round11-evidence` 触发 `bounded_model_token_limit_violation`（input 187 ≤ 512，output 222 > 64）；Gold 命中但答案未通过。
- T3：仅 `d3-03-agent-lifecycle` 因 Gold 未进入生产上下文未通过严格联合校验；任务答案全部正确。

## 原始结果文件

- `round12_d46e1ef2-dfd0-466a-8b6e-b6421994c643.json`
