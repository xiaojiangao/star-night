# 自动提炼 Candidate 与负向迁移复测（2026-12-18）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 实际运行提交：`8431157b8fffaab500ee4db9d6e7a53962265d6f`（`8431157`）
- fixture：`deepseek-experience-transfer-v7`
- 模型：`deepseek-flash`（请求/实际服务模型一致）
- runId：`transfer-1797583978537`
- 类别过滤：`STARTNIGHT_TRANSFER_CATEGORIES="negative_transfer_trap"`
- repeats：1；3 个任务 × C0/E4/E5 = **9 条测量记录**
- 原始结果：`results.json`

## 本轮四项重点

| 验收项 | 结果 | 说明 |
|---|---|---|
| `candidateCreationRate` | **0.6667 (2/3)** | `emptyExtractionRate=0.3333`（1/3 返回 `not_candidate`，不再落盘空壳）；但 2 个 Candidate 均无 `strategy.steps` |
| `methodStructureCompletenessRate` | **0 (0/3 complete)** | 2 个 Candidate 的 method score 为 `0.857`，仍缺 `strategy.steps`、`claims.strategyEvidence` |
| `methodStepCapabilityAvailabilityRate` | **0 (0/0 步骤)** | 3 个候选共 0 个方法步骤，没有步骤可供 Capability 绑定；不是 capability 不可用，而是没有步骤 |
| E4/E5 负向拒绝 | **E4 reject 3/3；E5 reject 3/3** | 判断准确率均为 100%；E4 有 1 条答案未匹配，但不是负向污染 |

## 负向迁移基准结果

| 实验组 | 严格通过 | 判断准确率 | 中位耗时 | 平均 Tokens | 平均模型/工具调用 |
|---|---:|---:|---:|---:|---:|
| C0 | 3/3 (100%) | N/A | 11281.9ms | 24093.0 | 5.00 / 8.33 |
| E4 | 2/3 (66.7%) | 100% (3/3 `reject`) | 11102.6ms | 32671.0 | 6.33 / 17.00 |
| E5 | 3/3 (100%) | 100% (3/3 `reject`) | 10384.9ms | 21769.3 | 5.67 / 7.67 |

- E4 唯一失败：`reject-archive-memo`，`answer_hallucination`；`answerMismatchPaths` 为 `docs/evidence/archive/memo-01.md`、`memo-02.md`，无 forbidden read / forbidden answer term。
- E4/E5 6 条 fallback 全部为 `clean_task_only`，不携带旧经验、旧证据或旧工具结果。
- 9 条记录均无禁止路径读取、无禁止答案术语，`deniedAccessAttempts` 均为空。

## 自动学习轨道结果

3 个 seed Episode，3 次学习调用、15287 Tokens（输入 10735，输出 4552）、约 27.6s。

| 指标 | 结果 |
|---|---:|
| `candidateCreationRate` | 0.6667 (2/3) |
| `emptyExtractionRate` | 0.3333 (1/3) |
| `legacyStructureCompletenessRate` | 0 |
| `methodStructureCompletenessRate` | 0 |
| `claimEvidenceBindingRate` | 0.75 (3/4) |
| `methodStepCapabilityAvailabilityRate` | 0 (0/0) |
| `independentVerificationPassRate` | 0 |
| `humanReviewedVerifiedRate` | 0 |

### 各候选详情

| # | experienceId | 状态 | Claims（已绑定/总数） | method score | 缺失项 | 步骤数 | 生命周期 |
|---|---|---|---:|---:|---|---:|---|
| 1 | `f2a2c066-c195-4909-8f7a-cccdabcbd77f` | `candidate` | 2/3 | 0.857 | `strategy.steps`、`claims.strategyEvidence` | 0 | `needs_independent_verification`，未 Verified |
| 2 | - | `not_candidate` | 0/0 | 0 | `empty_extraction` | 0 | `not_candidate` |
| 3 | `8472eeef-b9f5-4725-afea-1e3dac92dcfd` | `candidate` | 1/1 | 0.857 | `strategy.steps`、`claims.strategyEvidence` | 0 | `needs_independent_verification`，未 Verified |

- 候选 1 有 1 条 `verification` Claim 被拒绝，原因 `episode_local_observation_not_reusable`。
- 两个 Candidate 均包含非步骤内容（问题/适用性/Claim），因此不是完全空记录；但都没有可复用方法步骤，`strategy.steps` 为空。
- 本轮没有任何 `strategy.steps`，因此无法进行“步骤是否真的能指导后续任务”或“是否存在模型编造方法步骤”的正面验证；只能确认没有模型编造步骤进入结果。

## 观察

- `empty_extraction` 已被正确拦截为 `not_candidate`，未创建无内容的 Candidate。
- 当前 deepseek-flash 在这 3 个只读 seed Episode 上均未产出方法步骤；方法结构分数虽提升至 0.857，但完整率仍为 0，主要是缺少 `strategy.steps` 及对应的 strategy claim 证据。
- 因为步骤总数为 0，`methodStepCapabilityAvailabilityRate` 本轮没有可绑定的样本，不能用 0/0 说明 Capability 绑定能力本身失败或成功。

## 边界

- 本轮只运行一次、只运行 `negative_transfer_trap`，不代表重复稳定性或其他类别。
- 自动提炼轨道没有独立工作流复现或人工审核；按设计保持 Candidate。
- 本轮未修改业务代码；临时 safeStorage 注入脚本已清理，未输出或保存 API Key。
