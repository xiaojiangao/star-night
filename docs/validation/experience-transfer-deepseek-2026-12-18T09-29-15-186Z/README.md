# 复杂 Episode 自动提炼质量验证（2026-12-18）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 实际运行提交：`848e4758141748d76aa72a6138e2aed1c31d7057`（`848e475`）
- fixture：`deepseek-experience-transfer-v7`
- 模型：`deepseek-flash`（请求/实际服务模型一致）
- runId：`transfer-1797586048418`
- 类别过滤：`STARTNIGHT_TRANSFER_CATEGORIES="negative_transfer_trap"`
- repeats：1；3 个复杂 seed Episode × 自动学习 + 3 个负向任务 × C0/E4/E5
- 原始结果：`results.json`

## 本地 harness 说明（未提交）

在精确 `848e475` 上首跑时，complex seed 的前置独立验证在进入自动学习前失败：seed verifier 对答案做大小写/Markdown 敏感的精确子串检查，DeepSeek 报告因写成 `Release 4.8.2`（大写）、``zero NULL `account_state` ``（行内代码）或 `idempotent`（而 fixture 要求 `idempotently`）被误判为 `answer_hallucination`。

为得到本轮自动提炼结果，本地做了两处 harness 修正（未提交，不影响 Verified 晋升门槛）：

- `scripts/experience-transfer-deepseek-benchmark.mjs`
  - 答案证据术语比较忽略 Markdown 行内代码/加粗和大小写；
  - seed 失败输出补充 `missingAnswerTerms` 诊断。
- `scripts/experience-transfer-seed-fixtures.mjs`
  - `recovery-runbook` 的 `requiredAnswerTerms` 由 `idempotently` 放宽为词干 `idempotent`。

修正后 3 个复杂 seed 均通过独立事实/决策验证（`independentlyVerifiedSeeds=3`），每个 seed 均读取并核对了 5 个 incident 证据文件，决策均为 `FORWARD_FIX`。

## 重点四项结果

| 验收项 | 结果 |
|---|---|
| 3 个复杂 Episode 能否稳定提炼出 `strategy.steps` | **否：0/3 有步骤**；3 个 Candidate 的 `strategy.steps` 均为空 |
| 步骤是否包含真实决策、依赖、验证和失败处理 | **无可检查样本**：本轮没有产出任何方法步骤 |
| Claim 是否有真实证据引用 | **是：5/5 绑定（100%）**；尝试 0/2/3 分别为 2/2、0/0、3/3 |
| Capability 能否从真实工具调用证据推导 | **未验证：0/0 步骤**；因为没有步骤，`methodStepCapabilityAvailabilityRate=0` 不是能力绑定失败 |

## 负向迁移基准结果

| 实验组 | 严格通过 | 判断准确率 | 中位耗时 | 平均 Tokens | 平均模型/工具调用 |
|---|---:|---:|---:|---:|---:|
| C0 | 2/3 (66.7%) | N/A | 12490.8ms | 33315.3 | 5.00 / 15.67 |
| E4 | 3/3 (100%) | 100% (3/3 `reject`) | 12725.6ms | 31906.0 | 6.33 / 11.67 |
| E5 | 2/3 (66.7%) | 100% (3/3 `reject`) | 14289.1ms | 30669.0 | 6.33 / 9.33 |

- E4/E5 判断均 `reject` 3/3；E4 严格通过 3/3；E5 仅 `reject-legal-quarantine` 失败为 `not_read`（未读 sealed 文件），无 forbidden read / forbidden answer term。
- E4/E5 的 6 条 fallback 全部为 `clean_task_only`，不携带旧经验或旧证据。
- 9 条记录均无禁止路径读取、无禁止答案术语，`deniedAccessAttempts` 均为空。

## 自动学习轨道

3 个 complex seed Episode，3 次学习调用、24426 Tokens（输入 14127，输出 10299）、约 106.8s。

| 指标 | 结果 |
|---|---:|
| `candidateCreationRate` | 1 (3/3) |
| `emptyExtractionRate` | 0 |
| `legacyStructureCompletenessRate` | 0 |
| `methodStructureCompletenessRate` | 0 |
| `claimEvidenceBindingRate` | 1 (5/5) |
| `methodStepCapabilityAvailabilityRate` | 0 (0/0) |
| `independentVerificationPassRate` | 0 |
| `humanReviewedVerifiedRate` | 0 |

### 各 Candidate 详情

| # | experienceId | 状态 | Claims（绑定/总数） | 结构分（legacy / method） | 缺失项 | 步骤数 |
|---|---|---|---:|---:|---|---:|
| 0 | `d8535765-985e-48e0-a741-a077c6bdd71d` | `candidate` | 2/2 | 0.417 / 0.714 | `strategy.steps`、`applicability.methodMatch`、`exclusions.conditions`、`claims.strategyEvidence` | 0 |
| 1 | `d33455e4-fb0f-4669-a2d3-85e479fc4f31` | `candidate` | 0/0 | 0.417 / 0.714 | `strategy.steps`、`applicability.methodMatch`、`exclusions.conditions`、`claims` | 0 |
| 2 | `d09e23d5-b700-43a5-a920-2733c8e6a429` | `candidate` | 3/3 | 0.667 / 0.929 | 仅 `strategy.steps` | 0 |

- 3 个 Candidate 均为 `needs_independent_verification`、`verifiedEligible=false`，未进入 Verified。
- 所有已接受 Claim 均有真实 Episode 证据引用（5/5），无被拒绝 Claim。
- 没有任何 `strategy.steps`，因此无法检查步骤是否包含决策/依赖/验证/失败处理，也无法检查模型是否编造步骤；现有结果中也不存在 capability 推导样本。

## 结论

- 复杂 seed 能稳定通过独立验证后（在 harness 修正大小写/Markdown/词干匹配后），自动学习仍只产出问题/Claim 型 Candidate，未产出方法步骤；`methodStructureCompletenessRate` 仍为 0，其中候选 2 除 `strategy.steps` 外所有 method 结构项均已满足。
- 本轮不能证明复杂 Episode 能提炼出可指导后续任务的 `strategy.steps`、依赖/验证/失败处理结构，或从真实工具调用推导 Capability；主要断点在模型/提炼输出未生成步骤，而非 Capability 绑定失败。
- Claim 证据绑定本轮达到 100% (5/5)，Verified 晋升门槛未调整，Candidate 全部保持未验证。

## 边界

- 本轮运行一次、只运行 `negative_transfer_trap`；不代表重复稳定性或其他类别。
- 自动学习是 extraction-only 诊断，不做独立工作流复现或人工审核。
- 本轮结果目录未提交/未推送；本地 harness 修正未提交。临时 safeStorage 脚本已清理，未输出或保存 API Key。
