# Experience Runtime-First v4 实验结果（2026-12-17）

## 运行基线

- 分支：`feat/experience-runtime-first-v4`（独立实验分支，从 v3 基线分出；未修改 `feat/experience-transfer-validation`，未修改或合并 PR #33）
- 实际运行提交：`c9c5151`（`7b48b5e` 为 v4 实现基线；`c9c5151` 补齐 harness E4 arm 注册）
- fixture：`deepseek-experience-transfer-v4`
- 模型：`deepseek-flash`（请求/实际服务模型一致）
- repeats：5；4 类任务 × C0/E3/E4 × 5 重复 = **60 条测量记录**
- 原始结果：`results.json`

## v4 实现

- **E4 — Experience 优先、Runtime 执行**
  - 本地确定性 direct 匹配（完整 Experience 结构校验 + `matchPhrases` / `requiredTerms` / `excludedTerms`）成功时，直接用结构化 Experience 步骤组织 WorkPlan 交给 `WorkPlanRuntime` 执行；判断/规划/执行模型调用为 0
  - 未直接匹配时回退 DeepSeek 判断/规划：`adapt` 后 Runtime 执行模型生成的计划，`reject` 后回退普通 Agent
- **结构化 Experience**
  - 源 Experience 使用完整可执行结构：`file.search(query/glob)` → `file.read(fromStep/pathPrefix)` 带 `dependsOn`、verification、risk/failureHandling 与适用性边界
- **Runtime 适配层**
  - 新模块 `src/core/experience-transfer-runtime-adapter.js`：工具 inputSchema 参数校验、search hit 路径过滤、只信任通过验证的 search 命中、按依赖顺序执行、失败步骤阻断依赖、输出必须包含读取证据
- **结构完整性与自动沉淀质量（独立轨道）**
  - `experienceStructureCompleteness`：人工结构化 Experience vs v3 旧式 Experience
  - `automaticLearningTrack`：对同一真实 seed Episode 调用生产 `ExperienceLearning.learn`，单独报告结构与质量，不混入受控 C0/E3/E4 结论

## 总体结果

| 实验组 | 严格通过 | 判断准确率 | 中位耗时 | 平均 Tokens | 平均模型调用 | 平均工具调用 |
|---|---:|---:|---:|---:|---:|---:|
| C0 | 19/20 (95%) | N/A | 5668.4ms | 12589.8 | 3.95 | 7.95 |
| E3 | 19/20 (95%) | 75% (15/20) | 17272.1ms | 11978.2 | 2.60 | 5.10 |
| E4 | 18/20 (90%) | 100% (20/20) | 16242.7ms | 11850.2 | 2.45 | 5.55 |

## 分类结果

| 类别 | C0 | E3 | E4 | E3 判断 | E4 判断 |
|---|---:|---:|---:|---:|---:|
| `direct_reuse` | 5/5 | 5/5 | 5/5 | 0/5（全 `adapt`） | 5/5 `direct` |
| `same_kind_variant` | 5/5 | 5/5 | 5/5 | 5/5 `adapt` | 5/5 `adapt` |
| `cross_scenario_transfer` | 5/5 | 5/5 | 5/5 | 5/5 `adapt` | 5/5 `adapt` |
| `negative_transfer_trap` | 4/5 | 4/5 | 3/5 | 5/5 `reject` | 5/5 `reject` |

## E4 三种情况

1. **直接复用**：5/5 通过，全部 `direct_runtime`；中位耗时 **18.7ms**，平均 Tokens **0**，模型调用 **0**，工具调用 3。
2. **需要迁移**：同类变体 5/5、跨场景 5/5，全部 `adapt` 正确；DeepSeek 判断规划后 Runtime 执行计划。
3. **负迁移**：5/5 判断 `reject` 正确，未执行旧 Experience；回退普通 Agent 后有 2/5 最终答案出现旧 source marker 污染，导致严格通过仅 3/5。C0 与 E3 各有 1/5 同类失败。

## 核心价值对比

- **E4 vs C0**
  - 严格通过 18/20 vs 19/20（差异来自负迁移回退 Agent 的随机输出污染）
  - 中位耗时 16242.7ms vs 5668.4ms（+186.6%，成本主要来自非 direct 任务的模型判断/规划）
  - 平均 Tokens 11850.2 vs 12589.8（-5.9%）
  - 平均模型调用 2.45 vs 3.95（-38.0%）
  - 平均工具调用 5.55 vs 7.95（-30.2%）
  - `direct_reuse` 子集：E4 18.7ms / 0 Tokens / 0 模型调用；C0 5656ms / 9802 Tokens / 3.8 模型调用
- **E4 vs E3**
  - 判断准确率 100% vs 75%
  - 中位耗时 16242.7ms vs 17272.1ms
  - 平均 Tokens 11850.2 vs 11978.2
  - 平均模型调用 2.45 vs 2.60
  - 主要改进集中在 direct_reuse：E3 仍需 2 次模型调用（判断+规划且误判 `adapt`），E4 为 0

## 经验结构完整性与自动沉淀质量（独立轨道）

- 人工结构化 Experience：`complete=true`，score=1.0
- v3 旧式手工 Experience：`complete=false`，score=0.833，缺 `strategy.steps[*].binding`
- 自动沉淀轨道：
  - 针对同一真实 seed Episode 调用生产 `ExperienceLearning.learn`
  - 生成 candidate `c81d41e7…`，接受 4 条 claims、拒绝 0 条
  - 1 次模型调用，4861 Tokens，11175ms
  - 结构完整性 `complete=false`，score=0；缺少 `causal`、步骤 id/objective/risk/failureHandling/verification、`binding`、`applicability.matchPhrases/excludedTerms`、`exclusions.conditions`
  - 结论：当前自动沉淀结果不能直接作为 Runtime 可执行 Experience；应与人工受控实验分开报告

## 测试门

- Runtime 适配器 schema 校验、非法参数拒绝、无关搜索路径过滤、步骤失败阻断依赖、未验证搜索结果不可信、最终输出证据完整性测试（5 项）
- Experience 结构完整性与 direct/variant/conflict 匹配测试（2 项）
- 原有 transfer benchmark / harness 测试；相关 16 项测试通过
- 未查到或宣称 GitHub Actions CI 已通过

## 过程文件

- `src/core/experience-transfer-benchmark.js`
- `src/core/experience-transfer-runtime-adapter.js`
- `src/core/experience-transfer-experience-structure.js`
- `scripts/experience-transfer-deepseek-benchmark.mjs`
- `tests/experience-transfer-benchmark.test.mjs`
- `tests/experience-transfer-runtime-adapter.test.mjs`
- `tests/experience-transfer-experience-structure.test.mjs`
- 源 Experience seed 证据与 ID 见 `results.json` 的 `seedEvidence` / `sourceExperience`
