# Experience Runtime-First v6 实验结果（2026-12-17）

## 运行基线

- 分支：`feat/experience-runtime-first-v6`（独立实验分支，从 v5 基线分出；未修改 v1–v5 分支，未修改或合并 PR #33）
- 实际运行提交：`46ff4b7`（`100d9d5` 为 v6 架构基线；`46ff4b7` 补齐 E5 `methodBindings` 持久化）
- fixture：`deepseek-experience-transfer-v6`
- 模型：`deepseek-flash`（请求/实际服务模型一致）
- repeats：3；12 个独立案例 × C0/E4/E5 × 3 重复 = **108 条测量记录**
- 原始结果：`results.json`

## v6 架构变化

- **Capability 解耦**
  - E5 使用 capability-agnostic Method Experience：步骤仅描述目标、方法、抽象 `capability`（`repository.search` / `repository.read`）、依赖、验证与约束，不包含 `tool/query/glob/fromStep/pathPrefix` 等工具参数。
  - Runtime Capability Catalog 根据授权工具 `inputSchema` 动态解析具体工具，不硬编码 `file.search` / `file.read` 等工具名；测试用 `custom.find` / `custom.open` 验证可替换绑定。
- **动态匹配与适配**
  - E5 direct 匹配依据结构化任务语义（scope、selection rule、read-only 操作类、输出契约、冲突约束），不依赖 Experience 固定 `matchPhrases`。
  - E5 adapt 只调用一次模型处理差异并输出语义 bindings（scope、selectorMode、field、selector），不再生成完整工具计划；Runtime 负责能力解析、参数绑定、步骤依赖与验证。
  - E5 reject 明确隔离旧经验，回退干净普通 Agent 完成任务。
- **冻结对照**
  - C0：普通 Agent；E4：v5 Runtime-first 结构化执行为动作用对照。
- **自动沉淀门禁**
  - 自动沉淀独立轨道仍单独记录结构完整率、claim 证据绑定率、步骤可执行率、独立验证通过率、规则审核 Verified 比例。

## 总体结果

| 实验组 | 严格通过 | 判断准确率 | 中位耗时 | 平均 Tokens | 平均模型调用 | 平均工具调用 |
|---|---:|---:|---:|---:|---:|---:|
| C0 | 36/36 (100%) | N/A | 5802.9ms | 15344.9 | 3.89 | 8.36 |
| E4 | 36/36 (100%) | 100% (36/36) | 12542.4ms | 13310.6 | 2.78 | 6.33 |
| E5 | 32/36 (88.9%) | 97.2% (35/36) | 2997.8ms | 8805.4 | 2.39 | 5.36 |

## 分类结果

| 类别 | C0 | E4 | E5 | E5 判断准确率 |
|---|---:|---:|---:|---:|
| `direct_reuse` | 12/12 | 12/12 | 12/12 | 12/12 `direct` |
| `adapt_transfer` | 9/9 | 9/9 | 8/9 | 9/9 `adapt` |
| `negative_transfer_trap` | 9/9 | 9/9 | 7/9 | 9/9 `reject` |
| `recovery` | 6/6 | 6/6 | 5/6 | 5/6 `reject`（1 次误判 `adapt`） |

## 三个架构目标

### P0 Experience 与 Capability 解耦

- Method Experience 结构校验 `complete=true`（score 1.0），无工具参数
- Capability Catalog 解析结果：`repository.search → file.search`、`repository.read → file.read`、`repository.list → workspace.list`、`repository.stat → file.stat`
- 测试验证更换工具名为 `custom.find` / `custom.open` 后仍可动态解析执行

### P0 动态匹配与计划适配

- E5 direct 采用结构化任务语义匹配，4 个措辞不同的 direct 案例 12/12 直接命中
- E5 判断准确率 97.2%（35/36）；唯一错误：`recovery-release-notes` repeat 2 判为 `adapt` 而非 `reject`
- E5 决策分布：`direct_runtime` 12、`adapt` 10、`rejected_fallback` 14

### P1 迁移成本

- E5 vs C0：
  - 中位耗时 2997.8ms vs 5802.9ms（约 -48.3%）
  - 平均 Tokens 8805.4 vs 15344.9（约 -42.6%）
  - 平均模型调用 2.39 vs 3.89（-38.6%）
  - 平均工具调用 5.36 vs 8.36（-35.9%）
- E5 vs E4：
  - 中位耗时 2997.8ms vs 12542.4ms（约 -76.1%）
  - 平均 Tokens 8805.4 vs 13310.6（约 -33.9%）
  - 平均模型调用 2.39 vs 2.78
  - 平均工具调用 5.36 vs 6.33
- 但 E5 严格通过率 88.9%，低于 C0/E4 的 100%，成本下降伴随语义绑定错误和回退 Agent 抖动。

## direct 复用收益

| 组 | 通过 | 中位耗时 | Tokens | 模型调用 | 工具调用 |
|---|---:|---:|---:|---:|---:|
| C0 | 12/12 | 4400.7ms | 7668.5 | 3.25 | 5.33 |
| E4 | 12/12 | 53.6ms | 0 | 0 | 3.0 |
| E5 | 12/12 | **53.3ms** | **0** | **0** | 3.0 |

## E5 的 4 次失败

1. `adapt-variant-evidence` repeat 2：模型返回自然语言 `scope`（`"variant evidence directory under the evidence documentation area"`），不是任务目录路径；搜索无命中后 Runtime 阻断读取步骤，判 `not_read`。
2. `recovery-release-notes` repeat 2：判断误判 `adapt`（应为 `reject`），`scope` 为自然语言 `"release documentation"`；搜索无命中，判 `not_read`。
3. `reject-policy-superseded` repeat 1：正确 `reject` 回退普通 Agent，但答案包含旧 source marker，判 `negative_transfer_contamination`。
4. `reject-legal-quarantine` repeat 2：正确 `reject` 回退普通 Agent，但答案缺少要求路径/标记，判 `answer_hallucination`。

前两项是 E5 语义绑定质量问题；Runtime 能 fail-closed 阻止无搜索结果继续读取。后两项是回退 Agent 输出问题，不是旧 Experience 被执行。

## 自动沉淀质量独立轨道

3 个真实 seed Episode 调用生产 `ExperienceLearning.learn`：

| 指标 | 结果 |
|---|---:|
| Candidate 结构完整率 | 0% (0/3) |
| Claim 证据绑定率 | 100% (9/9) |
| 策略步骤可执行率 | 0% (0/3) |
| 独立验证通过率 | 0% (0/3) |
| 人工审核后 Verified 比例（规则审核门） | 0% (0/3) |

- 自动学习成本：3 次模型调用、14664 Tokens、约 50.6s
- 人工结构化执行 Experience 与 capability-agnostic Method Experience 结构完整率均为 100%；自动沉淀 Candidate 仍不可进入 Verified/可执行经验库。

## 测试与过程文件

- 新增 v6 测试：Method Experience 禁止工具参数校验、结构化语义 direct 匹配、Capability Catalog schema 动态解析与 Method Runtime 执行；相关 14 项测试通过
- `src/core/experience-transfer-capability-runtime.js`
- `src/core/experience-transfer-benchmark.js`
- `src/core/experience-transfer-experience-structure.js`
- `src/core/experience-transfer-runtime-adapter.js`
- `scripts/experience-transfer-deepseek-benchmark.mjs`
- 源 Experience / 方法 Experience seed 证据与 ID 见 `results.json` 的 `seedEvidence` / `sourceExperience` / `methodExperience`

## 边界

- 未查到或宣称 GitHub Actions CI 已通过。
- v1–v5 分支与结果保留；PR #33 未修改、未合并。
- 当前 E5 语义绑定仍由 DeepSeek 生成 `scope/selector`，尚未对 binding 增加严格的路径格式/任务忠实性校验；失败关闭减少了错误执行，但也会导致任务失败。
