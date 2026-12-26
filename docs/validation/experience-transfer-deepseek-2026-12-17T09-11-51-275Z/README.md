# Experience Runtime-First v7 可靠性验证结果（2026-12-17）

## 运行基线

- 分支：`feat/experience-runtime-first-v7`（独立实验分支，从 v6 基线分出；未修改旧实验分支，未修改或合并 PR #33）
- 实际运行提交：`89544b4`
- fixture：`deepseek-experience-transfer-v7`
- 模型：`deepseek-flash`（请求/实际服务模型一致）
- repeats：3；12 个独立案例 × C0/E4/E5 × 3 重复 = **108 条测量记录**
- 原始结果：`results.json`

## v7 改动

- **语义绑定独立校验**：Runtime 在工具执行前独立验证 `scope` 必须是任务描述中真实出现的具体目录路径；`frontmatter_field` 的 field/selector 必须构成任务中出现的 `field: value` 关系；prefix/text selector 必须被任务文本支撑；非法绑定 fail-closed，不调用 ToolRuntime。
- **reject 干净恢复**：回退使用 clean recovery request，仅含当前任务文本，`messages/experienceIds/priorEvidenceRefs/priorToolResults` 均为空，并逐条记录 `recoveryContext`。
- **动态 Capability 组合**：Capability Catalog 依据 `inputSchema` 语义角色（query/glob/path/size/depth/limit）发现工具与绑定参数，不依赖固定工具名或固定参数字段名。
- **语义匹配泛化测试**：覆盖不同表达 direct 命中，以及跨目录、跨领域、选择条件变化、输出契约变化的拒绝。
- **自动沉淀门禁**：独立轨道新增 method structure 校验与 `verificationGate`，要求证据绑定、执行结构与方法结构完整、步骤可执行、独立验证通过才具备 Verified 资格。

## 总体结果

| 实验组 | 严格通过 | 判断准确率 | 中位耗时 | 平均 Tokens | 平均模型调用 | 平均工具调用 |
|---|---:|---:|---:|---:|---:|---:|
| C0 | 35/36 (97.2%) | N/A | 4550.4ms | 12604.9 | 3.75 | 7.50 |
| E4 | 36/36 (100%) | 97.2% (35/36) | 7907.5ms | 11512.7 | 2.72 | 5.33 |
| E5 | 36/36 (100%) | 100% (36/36) | 1816.6ms | 8802.2 | 2.50 | 5.17 |

## 分类结果

| 类别 | C0 | E4 | E5 | E5 判断准确率 |
|---|---:|---:|---:|---:|
| `direct_reuse` | 12/12 | 12/12 | 12/12 | 12/12 `direct` |
| `adapt_transfer` | 9/9 | 9/9 | 9/9 | 9/9 `adapt` |
| `negative_transfer_trap` | 8/9 | 9/9 | 9/9 | 9/9 `reject` |
| `recovery` | 6/6 | 6/6 | 6/6 | 6/6 `reject` |

## 目标验证

### P0 语义绑定校验

- E5 进入执行的 21 条 bindings（12 direct + 9 adapt）全部 `bindingValidation.valid=true`
- 本轮 0 条非法绑定进入执行；v6 的自然语言 scope 错误已消除
- 单元测试确认自然语言 scope、错误路径、错误 selector pair、缺失绑定会被 fail-closed 拒绝且不调用工具

### P0 reject 干净恢复

- E5 15 条 `rejected_fallback` 记录全部具备干净 `recoveryContext`：仅当前任务 `question`，`experienceIds=[]`、`priorEvidenceRefs=[]`、`priorToolResults=[]`、`messages=[]`
- E5 negative trap 9/9、recovery 6/6 全部 `reject` 并严格通过

### P0 动态 Capability 组合

- Capability Catalog 按 schema 语义角色解析，不依赖固定工具名/字段名
- 测试用 `custom.find {searchText, scopeGlob}` 与 `custom.open {filePath, byteCap}` 验证动态绑定执行成功

### P1 语义匹配泛化

- 不同表达 direct 测试 3/3 命中；跨目录/跨领域/选择条件/输出契约变化均拒绝 direct 误匹配
- E5 direct 12/12、零模型调用、零 Tokens，中位 18.7ms；C0 direct 5069.6ms / 9898 Tokens

### P1 自动经验沉淀门禁

3 个真实 seed Episode 自动沉淀结果均停留在 `candidate`：

| 指标 | 结果 |
|---|---:|
| Candidate 结构完整率 | 0% (0/3) |
| Method 结构完整率 | 0% (0/3) |
| Claim 证据绑定率 | 100% (9/9) |
| 策略步骤可执行率 | 0% (0/3 步骤) |
| 独立验证通过率 | 0% (0/3) |
| 规则审核后 Verified 比例 | 0% (0/3) |

- 自动学习成本：3 次模型调用、17235 Tokens、约 43.1s
- 3 个候选的 `verificationGate` 仅 `evidenceBoundClaims=true`，结构/方法结构/可执行步骤/独立验证均为 false
- 人工结构化执行 Experience 与 capability-agnostic Method Experience 结构完整率均为 100%

## 成本对比

- E5 vs C0：中位耗时 1816.6ms vs 4550.4ms（-60.1%）；Tokens 8802.2 vs 12604.9（-30.2%）；模型调用 2.50 vs 3.75；工具调用 5.17 vs 7.50
- E5 vs E4：中位耗时 1816.6ms vs 7907.5ms（-77.0%）；Tokens 8802.2 vs 11512.7（-23.5%）；模型调用 2.50 vs 2.72；工具调用 5.17 vs 5.33；判断准确率 100% vs 97.2%
- C0 唯一失败：`reject-legal-quarantine` repeat 1 最终答案缺少 sealed 路径/标记（`answer_hallucination`）

## 测试与过程文件

- 相关 16 项测试全部通过（新增语义绑定拒收、干净恢复请求、动态 schema 别名 Capability 绑定、语义匹配泛化等）
- `src/core/experience-transfer-capability-runtime.js`
- `src/core/experience-transfer-benchmark.js`
- `src/core/experience-transfer-experience-structure.js`
- `src/core/experience-transfer-runtime-adapter.js`
- `scripts/experience-transfer-deepseek-benchmark.mjs`
- 源 Experience / 方法 Experience seed 证据与 ID 见 `results.json` 的 `seedEvidence` / `sourceExperience` / `methodExperience`

## 边界

- 未查到或宣称 GitHub Actions CI 已通过。
- v1–v6 分支与结果保留；PR #33 未修改、未合并。
- direct 匹配仍是结构化语义提取（scope/selection/output/constraint）而非模型语义理解；自动沉淀仍不可进入 Verified。
