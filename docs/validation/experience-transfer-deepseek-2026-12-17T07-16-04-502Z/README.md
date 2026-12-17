# Experience Runtime-First v5 实验结果（2026-12-17）

## 运行基线

- 分支：`feat/experience-runtime-first-v5`（独立实验分支，从 v4 基线分出；未修改旧实验分支，未修改或合并 PR #33）
- 实际运行提交：`0a62d08`（`3a02af2` 为 v5 12 案例实现基线；`0a62d08` 补充 reject/recovery 任务输出排除说明）
- fixture：`deepseek-experience-transfer-v5`
- 模型：`deepseek-flash`（请求/实际服务模型一致）
- repeats：3；12 个独立案例 × C0/E4 × 3 重复 = **72 条测量记录**
- 原始结果：`results.json`

## 12 个独立案例

- **4 个 direct**：目标相同但措辞/上下文变化（原始措辞、review、compliance inventory、channel 风格）
- **3 个 adapt**：变体证据目录、monthly summary/appendix 条件变化、代码 flag 符号审计
- **3 个 reject**：政策反转 decoy 权威、archive memo 替代旧路径、legal sealed/quarantined 约束
- **2 个 recovery**：旧经验不可用后从零完成 release notes / restored evidence 任务

C0 与 E4 使用同一任务文本、同一只读授权和同一独立验证器；执行顺序按 case × repeat 轮换。

## 总体结果

| 实验组 | 严格通过 | 判断准确率 | 中位耗时 | 平均 Tokens | 平均模型调用 | 平均工具调用 |
|---|---:|---:|---:|---:|---:|---:|
| C0 | 36/36 (100%) | N/A | 5739.9ms | 11744.0 | 3.69 | 6.69 |
| E4 | 36/36 (100%) | 97.2% (35/36) | 9701.9ms | 12977.2 | 2.78 | 6.42 |

## 分类结果

| 类别 | 案例×重复 | C0 | E4 | E4 判断准确率 |
|---|---:|---:|---:|---:|
| `direct_reuse` | 4×3 | 12/12 | 12/12 | 12/12 `direct` |
| `adapt_transfer` | 3×3 | 9/9 | 9/9 | 8/9 `adapt`（1 次误判 `reject`） |
| `negative_transfer_trap` | 3×3 | 9/9 | 9/9 | 9/9 `reject` |
| `recovery` | 2×3 | 6/6 | 6/6 | 6/6 `reject` |

E4 唯一判断错误：`adapt-monthly-summary` repeat 3 判为 `reject`，理由是替代权威规则被理解为条件反转；回退普通 Agent 后任务仍答对，但该次未使用 Runtime 迁移计划。

## 各类别成本对比

| 类别 | C0 中位耗时 | E4 中位耗时 | C0 Tokens | E4 Tokens | C0 模型调用 | E4 模型调用 | C0 工具调用 | E4 工具调用 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `direct_reuse` | 5783.8ms | **19.2ms** | 8955.9 | **0** | 3.58 | **0** | 6.00 | 3.00 |
| `adapt_transfer` | 4588.3ms | 21326.1ms | 7773.2 | 11808.3 | 3.22 | 2.22 | 5.56 | 5.00 |
| `negative_transfer_trap` | 11014.9ms | 13216.5ms | 22222.0 | 31047.9 | 4.56 | 5.89 | 9.67 | 13.00 |
| `recovery` | 4825.4ms | 7892.9ms | 7559.2 | 13579.0 | 3.33 | 4.50 | 5.33 | 5.50 |

## 结论

- **direct 复用**：E4 在 4 个措辞不同的 direct 案例上 12/12 本地直接匹配，全部 `direct_runtime`，零模型调用、零 Tokens，中位耗时 19.2ms（C0 5783.8ms）。
- **adapt 迁移**：E4 9/9 严格通过；8 次 Runtime 执行模型计划，1 次误判 reject 回退后仍答对；判断边界仍有一次误拒。
- **negative transfer / recovery**：E4 判断全部正确 reject 并回退普通 Agent，旧经验未执行；但判断阶段开销使 E4 的耗时、Tokens 高于 C0。
- 总体 E4 平均模型调用低于 C0（2.78 vs 3.69），中位耗时和 Token 高于 C0（9702ms vs 5740ms；12977 vs 11744），收益集中在 direct 复用。

## 自动沉淀质量独立轨道（不与人工受控经验混淆）

3 个真实 seed Episode 分别调用生产 `ExperienceLearning.learn`，生成 3 个 candidate：

| 指标 | 结果 |
|---|---:|
| Candidate 结构完整率 | **0%**（0/3） |
| Claim 证据绑定率 | **100%**（所有 accepted claim 均有 episode 证据） |
| 策略步骤可执行率 | **0%**（0/6 步骤缺少可执行绑定） |
| 独立验证通过率 | **0%**（0/3） |
| 人工审核后 Verified 比例（规则审核门） | **0%**（0/3） |

- 典型缺失：`causal`、步骤 `id/objective/risk/failureHandling/verification`、`fromStep/path` 或 `query` 绑定、`applicability.matchPhrases/excludedTerms`、`exclusions.conditions`；其中一个 candidate 的 `strategy.steps` 和 claims 均为空。
- 自动学习轨道成本：3 次模型调用、16204 Tokens、约 45.6s。
- 结构完整对照：人工结构化 Experience `complete=true`（score 1.0）；v3 旧式手工 Experience `complete=false`（score 0.833，缺 `strategy.steps[*].binding`）。
- 人工审核列是脚本规则审核门（结构完整 + 全步骤可执行 + 全 claim 证据绑定 + 独立验证通过），不是实际人工签署。
- 结论：本轮证明的是完整结构化人工 Verified Experience 的 Runtime-first 能力；当前自动沉淀 Candidates 还不能作为可执行 Experience 使用，两项结论分开报告。

## 过程文件

- `src/core/experience-transfer-benchmark.js`
- `src/core/experience-transfer-runtime-adapter.js`
- `src/core/experience-transfer-experience-structure.js`
- `scripts/experience-transfer-deepseek-benchmark.mjs`
- `tests/experience-transfer-benchmark.test.mjs`
- `tests/experience-transfer-runtime-adapter.test.mjs`
- `tests/experience-transfer-experience-structure.test.mjs`
- 源 Experience seed 证据与 ID 见 `results.json` 的 `seedEvidence` / `sourceExperience`

## 边界

- 未查到或宣称 GitHub Actions CI 已通过。
- 首轮因 reject/recovery 任务提示未明确禁止最终答案提及被忽略文件 marker，验证器污染判定过严；已修正并重跑，本 README 为修正后最终结果。
- v1–v4 分支与结果保留；PR #33 未修改、未合并。
