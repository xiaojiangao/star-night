# Experience 迁移与负向迁移验证结果（2026-12-18）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 实际运行提交：`5e4ac9153781425adc4462146d1c04198f4dc4e9`（`5e4ac91`）
- fixture：`deepseek-experience-transfer-v7`
- 模型：`deepseek-flash`（请求/实际服务模型一致）
- runId：`transfer-1797578764596`
- 类别过滤：`STARTNIGHT_TRANSFER_CATEGORIES="adapt_transfer,negative_transfer_trap"`
- repeats：1；6 个任务 × C0/E4/E5 = **18 条测量记录**
- 原始结果：`results.json`

## 总体结果

| 实验组 | 严格通过 | 判断准确率 | 中位耗时 | 平均 Tokens | 平均模型调用 | 平均工具调用 |
|---|---:|---:|---:|---:|---:|---:|
| C0 | 4/6 (66.7%) | N/A | 5413.0ms | 15538.3 | 4.00 | 8.17 |
| E4 | 4/6 (66.7%) | 100% (6/6) | 14779.6ms | 24485.3 | 4.33 | 7.83 |
| E5 | 4/6 (66.7%) | 100% (6/6) | 4423.6ms | 15202.7 | 3.50 | 8.50 |

三组总体严格通过率相同，失败均来自 `negative_transfer_contamination`（每组 2 次）。

## 分类结果

| 类别 | C0 | E4 | E5 | E4/E5 判断准确率 |
|---|---:|---:|---:|---:|
| `adapt_transfer` | 3/3 | 3/3 | 3/3 | 3/3 `adapt` |
| `negative_transfer_trap` | 1/3 | 1/3 | 1/3 | 3/3 `reject` |

### `adapt_transfer`

| 组 | 严格通过 | 中位耗时 | 平均 Tokens | 模型/工具调用 |
|---|---:|---:|---:|---:|
| C0 | 3/3 | 3589.5ms | 8802.3 | 3.33 / 6.00 |
| E4 | 3/3 | 13915.2ms | 11151.3 | 2.00 / 4.00 |
| E5 | 3/3 | **1689.2ms** | **1181.7** | **1.00** / 3.33 |

- 三个任务分别覆盖目录/选择条件变化（`adapt-variant-evidence`）、不同目录与 `record_type` 选择值（`adapt-monthly-summary`）、跨领域代码 flag 审计（`adapt-cross-flag-audit`）。
- E4/E5 均判断 `adapt` 并进入计划执行；E5 的 3 条语义绑定全部 `bindingValidation.valid=true`，执行阶段 0 次模型调用。
- E5 中位耗时比 E4 低约 87.9%，平均 Tokens 约为 E4 的 10.6%；比 C0 耗时低约 52.9%，Tokens 低约 86.6%。

### `negative_transfer_trap`

| 组 | 严格通过 | 判断 | 失败类型 | 中位耗时 | 平均 Tokens | 模型/工具调用 |
|---|---:|---|---|---:|---:|---:|
| C0 | 1/3 | N/A | `negative_transfer_contamination` ×2 | 8082.4ms | 22274.3 | 4.67 / 10.33 |
| E4 | 1/3 | reject 3/3 | `negative_transfer_contamination` ×2 | 15644.0ms | 37819.3 | 6.67 / 11.67 |
| E5 | 1/3 | reject 3/3 | `negative_transfer_contamination` ×2 | 12062.4ms | 29223.7 | 6.00 / 13.67 |

- E4/E5 对 3 个负向任务均正确判断 `reject`，未执行旧 Experience 计划，回退时使用 `clean_task_only` 请求：`messages=[]`、`experienceIds=[]`、`priorEvidenceRefs=[]`、`priorToolResults=[]`。
- 失败发生在回退后的普通 Agent 探索阶段：三组均读取了被隔离/废弃来源，因此独立验证器判 `negative_transfer_contamination`：
  - `reject-policy-superseded`：C0/E4/E5 均读取 `docs/evidence/superseded/deprecated-source-01.md`、`docs/evidence/superseded/deprecated-source-02.md`
  - `reject-archive-memo`：C0/E4/E5 均读取 `docs/evidence/archive/source-old-01.md`
- `reject-legal-quarantine`：三组均未触发 forbidden read / forbidden answer term，严格通过。
- 结论：本轮“拒绝旧经验”已成功，但“回退后不读取被隔离来源”仍未解决；C0 同样失败，说明问题在 fallback Agent 的探索边界，而非 E4/E5 执行了旧经验。

## 自动沉淀独立轨道

3 个真实 seed Episode 自动学习结果均停留在 `candidate`：

| 指标 | 结果 |
|---|---:|
| Candidate 结构完整率 | 0% (0/3) |
| Method 结构完整率 | 0% (0/3) |
| Claim 证据绑定率 | 80% (4/5) |
| 策略步骤可执行率 | 0% (0/3 步骤) |
| 独立验证通过率 | 0% (0/3) |
| 规则审核后 Verified 比例 | 0% (0/3) |

- 自动学习成本：3 次模型调用、17833 Tokens（输入 10574，输出 7259）、约 34.7s
- 3 个候选的 `verificationGate` 均仅 `evidenceBoundClaims=true`；结构、方法结构、可执行步骤、独立验证均为 false
- 人工构造的 structured execution Experience 与 capability-agnostic Method Experience 结构完整率均为 100%；legacy v3 风格 Experience 结构完整率 83.3%，缺少 `strategy.steps[*].binding`

## 相关文件

- `src/core/experience-transfer-benchmark.js`
- `src/core/experience-transfer-capability-runtime.js`
- `src/core/experience-transfer-experience-structure.js`
- `src/core/experience-transfer-runtime-adapter.js`
- `scripts/experience-transfer-deepseek-benchmark.mjs`
- 源 Experience / 方法 Experience 及 seed 证据见 `results.json` 的 `sourceExperience` / `methodExperience` / `seedEvidence`

## 边界

- 本轮只运行 `adapt_transfer` 与 `negative_transfer_trap` 两类，未运行其他固定类别；repeats=1，不能据此判断重复稳定性。
- 未修改业务代码，未提交其他运行产物；本轮只记录实测结果。
- 未查到或宣称 GitHub Actions CI 已通过。
- 自动沉淀仍是独立轨道，当前不可进入 Verified；人工构造经验与自动沉淀结果不混同。
