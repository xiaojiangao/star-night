# 复杂 Episode 自动提炼诊断结果（2026-12-18）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 实际运行提交：`0d68937b38b4f74a6c3b622cb9996775e610cc6a`（`0d68937`）
- 纳入本次运行的最近提交：
  - `0d68937 fix: make strategy extraction diagnostics tolerate malformed steps`
  - `7d8e523 test: cover strategy extraction diagnostics and evidence grounding`
  - `7d02751 test: report raw strategy extraction diagnostics`
  - `5775ae5 feat: expose strategy extraction diagnostics`
- fixture：`deepseek-experience-transfer-v7`
- 模型：`deepseek-flash`（请求/实际服务模型一致）
- runId：`transfer-1797587220621`
- 类别过滤：`STARTNIGHT_TRANSFER_CATEGORIES="negative_transfer_trap"`
- repeats：1；3 个复杂 seed Episode + 9 条负向迁移测量记录
- 原始结果：`results.json`

## 复杂 Seed 前置验证

fixture：`incident-recovery-INC-2041-v1`；3 个 seed 全部通过独立证据/决策验证，`independentlyVerifiedSeeds=3`。每个 seed 均读取了 5 个 incident 证据文件，输出决策 `FORWARD_FIX`。

| Seed | 模型调用 | 工具调用 | Tokens |
|---|---:|---:|---:|
| 1 | 4 | 10 | 16801 |
| 2 | 4 | 9 | 17603 |
| 3 | 4 | 9 | 16711 |

## 自动提炼结果

3 个复杂 Episode 自动学习：3 次学习调用、26809 Tokens（输入 13603，输出 13206）、约 105.3s。

| 指标 | 结果 |
|---|---:|
| `candidateCreationRate` | 0.6667 (2/3) |
| `emptyExtractionRate` | 0.3333 (1/3) |
| `legacyStructureCompletenessRate` | 0 |
| `methodStructureCompletenessRate` | 0 |
| `claimEvidenceBindingRate` | 0.75 (6/8) |
| `methodStepCapabilityAvailabilityRate` | 0.8333 (5/6) |
| `independentVerificationPassRate` | 0 |
| `humanReviewedVerifiedRate` | 0 |

### 各候选详情

| # | experienceId | 状态 | Claims（已绑定/总数） | proposed/structured 步骤数 | capability 可用/总步骤 | method score | 缺失项 |
|---|---|---|---:|---:|---:|---:|---|
| 0 | `b6d95993-27cf-4f65-b5ec-86efca493cad` | `candidate` | 3/3 | 2/2 | 2/2 (`repository.read`, `repository.search`) | 0.857 | `strategy.steps[0].verification`、`strategy.steps[1].verification` |
| 1 | - | `not_candidate` (`empty_extraction`) | 0/0 | 0/0 | 0/0 | 0 | `experience` |
| 2 | `7be1d3e2-a681-4ecc-9023-2512aa750fa6` | `candidate` | 3/5（2 条 episode_local 被拒绝） | 4/4 | 3/4 (`repository.list`, `repository.read`, `repository.search`；`confirm_project_context` 缺 capability) | 0.929 | `strategy.steps[1].capability` |

- 全部 3 条 attempt 的 `extractionDiagnostics` 均已记录原始 proposed 步骤、有效证据引用数、工具证据数及 capability 落地数。
- 候选 0 的 2 个步骤：`collect-incident-evidence`（读取全部 incident 证据）→ `cross-check-incident-references`（检索交叉核对）；含 `dependsOn`、`objective`、`action`、`risk`、`failureHandling` 和 `evidenceRefs`。
- 候选 2 的 4 个步骤：`inventory_evidence_files` → `confirm_project_context` → `read_all_named_evidence` → `targeted_cross_check`；含依赖链、验证和失败处理。`confirm_project_context` 因未映射到 abstract capability（缺少对应工具映射）而不可执行。
- 候选 1 空提炼，被正确判为 `not_candidate`，不再落盘空壳 Candidate。
- 3 个候选均保持 `candidate`、`verifiedEligible=false`；未进入 Verified。

### 重点观察

- `strategy.steps` 本轮首次实际产出：候选 0 有 2 步、候选 2 有 4 步，共 6 步；但仍有 1/3 复杂 Episode 空提炼，且方法结构完整率仍为 0。
- 步骤包含真实依赖、验证和失败处理设计，证据都引用真实 `tool_call:` ID；但步骤内容偏向“证据收集/交叉核对”方法，没有覆盖事故恢复的核心决策分支（rollback 是否安全、FORWARD_FIX/ROLLBACK 选择、失败任务回放和停止条件）。
- Claim 证据绑定：6 条已接受 Claim 全部有真实 Episode 证据引用（6/6）；另 2 条 Claim 因 `episode_local_observation_not_reusable` 被拒绝，因此指标按总数记为 `6/8=0.75`。
- Capability：6 个步骤中 5 个从真实 `tool_call` 证据成功推导出抽象 capability（`repository.read/search/list`）；`confirm_project_context` 的工具有证据但仍无法映射，需后续补齐工具到 capability 的映射或保守排除该类步骤。
- 方法结构未完整的原因：候选 0 的 `verification` 是字符串而非 schema 期望的非空字符串数组；候选 2 缺 1 个 capability。

## 负向迁移结果

| 组 | 严格通过 | 判断准确率 | 中位耗时 | 平均 Tokens | 平均模型/工具调用 |
|---|---:|---:|---:|---:|---:|
| C0 | 3/3 | N/A | 11533.1ms | 29380.0 | 5.67 / 9.67 |
| E4 | 3/3 | 100% (3/3 `reject`) | 10240.9ms | 33653.7 | 6.00 / 16.00 |
| E5 | 3/3 | 100% (3/3 `reject`) | 8469.9ms | 29845.0 | 5.67 / 11.67 |

- E4/E5 全部正确拒绝负向迁移；6 条 fallback 全部 `clean_task_only`，不携带旧经验或旧证据。
- 9 条记录均无禁止路径读取、无禁止答案术语，`deniedAccessAttempts` 均为空。

## 边界

- 本轮运行一次、只运行 `negative_transfer_trap`；结果不代表重复稳定性或其他类别。
- 这是 complex Episode 自动提炼质量诊断，不是 Verified 晋升，也不是跨条件泛化；未降低现有晋升门槛。
- 结果目录未提交/未推送；临时 safeStorage 脚本已清理，未输出或保存 API Key。
