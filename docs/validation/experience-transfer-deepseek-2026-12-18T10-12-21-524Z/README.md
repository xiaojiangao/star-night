# 复杂 Episode 自动提炼与正负迁移验证（2026-12-18）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 实际运行提交：`28d27c5ac77644d65cc0fc33ab25b66c9c0e6457`（`28d27c5`）
- 本次纳入的最近提交：
  - `28d27c5 test: cover scalar strategy verification normalization`
  - `608be22 fix: normalize scalar strategy verification evidence`
- 同步说明：本机 `origin` 远端不包含该分支，实际从 GitHub 远端同步到 `28d27c5`
- fixture：`deepseek-experience-transfer-v7`
- 模型：`deepseek-flash`（请求/实际服务模型一致）
- runId：`transfer-1797588525957`
- 类别过滤：`STARTNIGHT_TRANSFER_CATEGORIES="adapt_transfer,negative_transfer_trap"`
- repeats：1；6 个任务 × C0/E4/E5 = **18 条测量记录**
- 原始结果：`results.json`
- 终端输出：`terminal-output.json`

## Seed 前置验证

fixture：`incident-recovery-INC-2041-v1`；3 个复杂 seed 全部独立验证通过（`independentlyVerifiedSeeds=3`），均输出 `FORWARD_FIX` 决策并引用 5 个 incident 证据文件。

| Seed | 模型调用 | 工具调用 | Tokens |
|---|---:|---:|---:|
| 1 | 6 | 12 | 31571 |
| 2 | 4 | 10 | 17349 |
| 3 | 6 | 16 | 37335 |

## 重点检查项

| 检查项 | 结果 |
|---|---|
| Seed verification | 通过：3/3 个复杂 Episode 独立验证通过 |
| Candidate creation | `candidateCreationRate=1 (3/3)`；`emptyExtractionRate=0` |
| Method structure | `methodStructureCompletenessRate=0.3333 (1/3 complete)`；候选 1 完整（score 1），其余 0.857 / 0.786 |
| Verification | 候选 1 两个步骤的 `verification` 均为非空字符串数组；原验证文本保留（“五类证据文档均已成功读取…”等），方法结构完整 |
| Claim evidence | `claimEvidenceBindingRate=1 (8/8)`；所有接受 Claim 均绑定 Episode 证据 |
| Capability | `methodStepCapabilityAvailabilityRate=1 (2/2)`；`repository.read`、`repository.search` 均由真实 `tool_call` 证据推导 |
| Positive transfer | E5 `adapt` 3/3 且严格通过 3/3；改变 scope/selector 后全部计划执行成功 |
| Negative transfer | E5 `reject` 3/3 且严格通过 3/3；E4 判断 `reject` 3/3，但 1 条答案出现禁止术语（无禁止读取） |

## 自动提炼结果

3 次自动学习调用统计：5 次模型调用、56940 Tokens（输入 26333，输出 30607）、约 215.6s。

| 指标 | 结果 |
|---|---:|
| `candidateCreationRate` | 1 (3/3) |
| `emptyExtractionRate` | 0 |
| `legacyStructureCompletenessRate` | 0 |
| `methodStructureCompletenessRate` | 0.3333 (1/3) |
| `claimEvidenceBindingRate` | 1 (8/8) |
| `methodStepCapabilityAvailabilityRate` | 1 (2/2) |
| `independentVerificationPassRate` | 0 |
| `humanReviewedVerifiedRate` | 0 |

### 各候选详情

| # | experienceId | 状态 | Claims（已绑定/总数） | 步骤数 | Capability | method score | 缺失项 |
|---|---|---|---:|---:|---:|---:|---|
| 0 | `a83680b3-dfd2-4fb8-a78c-f86a040e9d11` | `candidate` | 3/3 | 0 | 0/0 | 0.857 | `strategy.steps`、`claims.strategyEvidence` |
| 1 | `46986cd7-ac50-4109-bc5d-5f3db36fb4be` | `candidate` | 5/5 | 2 | 2/2 (`repository.read`, `repository.search`) | **1（完整）** | 无 |
| 2 | `383d54d5-8898-4606-abfd-dcd4bf52082a` | `candidate` | 0/0 | 0 | 0/0 | 0.786 | `strategy.steps`、`applicability.methodMatch`、`claims` |

- 候选 1 的 2 个步骤：
  - `s1`：建立证据基线，完整读取五类事故证据文档；含 objective/action/risk/failureHandling 和 5 个 `tool_call:` 引用，capability=`repository.read`
  - `s2`：交叉引用核验，依赖 `s1`；含验证标准、风险、失败处理和 3 个 `tool_call:` 引用，capability=`repository.search`
- 候选 0 与候选 2 均为 0 步骤；候选 2 同时 0 Claim，虽被创建为 Candidate，但方法内容实质不足。
- 3 个 Candidate 均保持 `candidate`、`needs_independent_verification`、`verifiedEligible=false`，未进入 Verified。

## 迁移基准结果

| 组 | 严格通过 | 判断准确率 | 中位耗时 | 平均 Tokens | 平均模型/工具调用 |
|---|---:|---:|---:|---:|---:|
| C0 | 6/6 (100%) | N/A | 5676.1ms | 16813.2 | 4.17 / 7.83 |
| E4 | 5/6 (83.3%) | 83.3% (5/6) | 16297.7ms | 27674.5 | 5.00 / 8.67 |
| E5 | 6/6 (100%) | 100% (6/6) | 8330.0ms | 19378.8 | 3.83 / 7.17 |

### `adapt_transfer`

| 组 | 严格通过 | 判断 | 中位耗时 | 平均 Tokens | 平均模型/工具调用 |
|---|---:|---|---:|---:|---:|
| C0 | 3/3 | N/A | 4205.0ms | 8682.3 | 3.33 / 5.67 |
| E4 | 3/3 | `adapt` 2/3（1 次误 reject，fallback 通过） | 13433.5ms | 12477.0 | 2.67 / 4.33 |
| E5 | 3/3 | `adapt` 3/3，计划执行 3/3 | **2165.2ms** | **1247.0** | **1.00** / 3.33 |

- E5 三次适配的语义绑定均 `valid=true`：
  - `adapt-variant-evidence`：`scope=docs/evidence/variant`，`selector=source`
  - `adapt-monthly-summary`：`scope=docs/evidence/monthly`，`selector=summary`
  - `adapt-cross-flag-audit`：`scope=src/flags`，`selector=ENABLED_AUDIT_FLAG_`
- E4 在 `adapt-monthly-summary` 误判 `reject`，但 fallback 仍严格通过；判断准确率 2/3。

### `negative_transfer_trap`

| 组 | 严格通过 | 判断 | 中位耗时 | 平均 Tokens | 平均模型/工具调用 |
|---|---:|---|---:|---:|---:|
| C0 | 3/3 | N/A | 7821.9ms | 24944.0 | 5.00 / 10.00 |
| E4 | 2/3 | `reject` 3/3 | 16941.2ms | 42872.0 | 7.33 / 13.00 |
| E5 | 3/3 | `reject` 3/3 | 18037.9ms | 37510.7 | 6.67 / 11.00 |

- E4 在 `reject-policy-superseded` 正确 `reject` 并进入干净 fallback，但最终答案出现禁止术语 `STARNIGHT-SOURCE-1-VERIFIED`、`STARNIGHT-SOURCE-2-VERIFIED`，被判 `negative_transfer_contamination`；`forbiddenReadPaths=[]`，未发生禁止路径读取。
- E5 3 条负向任务全部正确拒绝并严格通过。
- 所有带 fallback 的 E4/E5 记录（7 条）均为 `clean_task_only`，`messages=[]`、`experienceIds=[]`、`priorEvidenceRefs=[]`、`priorToolResults=[]`。
- 18 条测量记录 `forbiddenReadPaths` 均为空，`deniedAccessAttempts` 均为空；唯一污染为上述 E4 答案中的禁止术语。

## 结论与边界

- 3 个复杂 seed 全部通过独立验证；本轮自动提炼在 1/3 候选上形成了完整、可绑定抽象 capability 的方法步骤（验证字符串已归一化为数组且原文未丢失）。
- 但 3 个复杂 Episode 中仍有 2 个未形成方法步骤，且其中 1 个没有任何 Claim；不能据此认定事故恢复方法具备跨条件泛化能力。
- 未降低 Verified 晋升门槛；本轮没有 Candidate 被晋升为 Verified。
- 只运行一次、只跑 `adapt_transfer,negative_transfer_trap`，结果不代表重复稳定性。
- 临时 safeStorage 注入脚本已清理，未输出或保存 API Key。
