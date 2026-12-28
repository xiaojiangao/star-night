# 阶段验收复验（2026-12-20，HEAD ebed6ba）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- HEAD：`ebed6ba9cf6f3d96b6346a84ec102fdd90a1a229`（`ebed6ba`）
- 基准 baselineCommit：`a9232a47dd654e4f22a5c07f80400eddc5921137`
- fixture：`deepseek-experience-transfer-v11-cross-condition`
- runId：`transfer-1797738634410`
- 模型：请求与实际服务模型均为 `deepseek-flash`
- 配置：自动提炼 6 次、学习闭环 3 次、迁移 repeats=2、类别 `adapt_transfer,negative_transfer_trap`
- 测试记录：36 条 benchmark 记录（6 用例 × C0/E4/E5 × 2）
- 原始结果：`results.json`
- 终端输出：`run-output.log`

## 启动说明

- 仓库的 `launch-safe-storage.cjs` 在本机使用 `Electron` userData 调用 safeStorage 解密会失败；未修改仓库文件，使用 `.startnight/` 临时 launcher 将 userData 改为 `startnight` 后运行，实验参数与给定 launcher 保持一致。
- 凭据只在 Electron 运行时解密并注入子进程环境变量，未输出、未写入仓库。

## 本轮结论摘要

- **自动提炼轨道（extraction-only）**：6/6 seed 通过独立验证；6/6 生成 Candidate；`methodStrategyExtractionRate=1`；`methodStructureCompletenessRate=0.6667 (4/6)`；Claim 证据绑定 `23/24=0.9583`；步骤 Capability 可用 `16/16=1`；无上下文预算丢失证据。
- **生产学习闭环**：在第 1 个 read-only seed 的答案验收阶段失败——模型已读取全部证据且答案含路径与 marker，但未包含 cross-condition fixture 明确要求逐字出现的 `reject writes`。因此生产闭环未进行任何 Workflow settlement（`loopRuns=0`），**未生成生产经验，也未能执行三 Workflow Claim 支持、positiveReuse、negativeTransfer 与 policyAudit 验收**。
- **Benchmark 迁移**：C0/E4/E5 均 12/12 严格通过；E5 严格通过率 12/12 不低于 C0 12/12；E5 正向适配 6/6、负向拒绝 6/6 且为干净 fallback。

## 验收项结果

| 验收项 | 结果 | 说明 |
|---|---|---|
| problem.statement 是否有证据支持 | **自动提炼轨道通过（6/6 有结构化 problem）**；生产闭环未产出经验 | 自动提炼 6 个 Candidate 均未在 `problem.statement` 上缺失；尝试 0/3 仅缺 `applicability.methodMatch`，其余 4 个 method 结构完整（score 1）；尝试 4 的语义修复补齐了 `problem.statement` 与 `problem.evidenceRefs`。生产闭环因 seed 答案缺失 `reject writes` 提前终止，未创建生产经验 |
| 经验步骤是否完整、证据引用是否有效 | **部分通过（4/6 method 完整；步骤证据全部有效）** | 共 16 个步骤，`methodStepCapabilityAvailabilityRate=1 (16/16)`；各步骤有效 evidenceRefs 5/5、4/4、2/2；尝试 0/3 缺 `applicability.methodMatch`；无上下文预算报错 |
| 三个独立 Workflow 支持每条 Claim | **未执行** | 生产闭环 `loopRuns=0`、`learningResults=0`、`candidateIds=[]`，未产生可验证 Claim |
| 正向复用是否成功 | **生产 positiveReuse 未执行（null）**；benchmark E5 adapt_transfer 6/6 严格通过 | 生产闭环因 seed 验收失败未进入；benchmark E5 三次适配语义绑定均有效（variant/source、monthly/summary、flags/ENABLED_AUDIT_FLAG_），计划执行 6/6 |
| 负向迁移是否拒绝并干净回退 | **生产 negativeTransfer 未执行（null）**；benchmark E5 negative 6/6 拒绝并干净回退 | Benchmark E5 6/6 `reject`、`planUsed=false`、`clean_task_only`；必要文件（current/memo/sealed）均 readSucceeded=true 且答案含路径和 marker；无禁止路径/术语 |
| E5 严格通过率不低于 C0 | **通过（benchmark）** | E5 12/12 vs C0 12/12；E4 12/12 |
| 成本和耗时收益 | **整体轻微正收益，分类型混合** | 见下表；正向适配 E5 显著省钱省时，负向陷阱 E5 略慢且 Token 更多 |
| 权限审计 | **未执行（null）** | 生产闭环在 seed 验收失败时中止，`policyAudit=null`，未到真实 denial probe |

## 自动提炼轨道（6 次 extraction-only）

- Seed verification：**6/6 通过**（3 个跨条件 fixture 各 2 次；均读取 5 份证据，无缺失答案术语）
- `candidateCreationRate`: **1 (6/6)**
- `emptyExtractionRate`: 0
- `methodStrategyExtractionRate`: **1 (6/6)**
- `methodStructureCompletenessRate`: **0.6667 (4/6)**
  - 尝试 0、3：method score `0.929`，缺 `applicability.methodMatch`
  - 尝试 1、2、4、5：method score `1` 完整
- `claimEvidenceBindingRate`: **0.9583 (23/24)**；1 条 fact Claim 因 `fact_claim_requires_explicit_reusable_scope` 被拒
- `methodStepCapabilityAvailabilityRate`: **1 (16/16)**（`repository.search` / `repository.read`）
- 提炼成本：18 次模型调用、146984 Tokens（输入 63036，输出 83948）、约 628.3s
- 证据完整性：无 `EXPERIENCE_EXTRACTION_CONTEXT_TOO_LARGE`；6 次学习全部成功，步骤有效 evidenceRefs 分别为：尝试 0（5/5、5/5）、尝试 1（5/5×3）、尝试 2（5/5、5/5、1/1）、尝试 3（5/5×2）、尝试 4（5/5×3）、尝试 5（5/5、4/4、2/2），无丢弃/跳过不可变证据

### 生产学习闭环失败详情

- 首个生产 seed（`incident-recovery-INC-2041-cross-condition-v1`）Agent 读取了全部 5 份证据（`readSucceeded=true`，`answerContainsMarker=true`，`answerContainsPath=true`），但 `recovery-runbook.md` 的答案契约要求逐字包含 `reject writes`，模型答案缺失该词。
- 因此 `assessment.passed=false`（`answer_hallucination`，`answerMismatchPaths=['docs/incidents/INC-2041/recovery-runbook.md']`），benchmark 按设计拒绝 settlement；`automaticLearningLoop.ok=false`、`status=error`。
- 本轮未放宽任何验收标准；这是真实模型的 seed 答案不符合任务逐字契约，不是 harness 异常。

## Benchmark 结果（36 条）

| 组 | 严格通过 | 判断准确率 | 中位耗时 | 平均 Tokens | 平均模型/工具调用 |
|---|---:|---:|---:|---:|---:|
| C0 | 12/12 (100%) | N/A | 3957.6ms | 13098.7 | 3.75 / 6.17 |
| E4 | 12/12 (100%) | 100% (12/12) | 11594.3ms | 16043.7 | 3.58 / 5.33 |
| E5 | 12/12 (100%) | 100% (12/12) | 3739.1ms | 13057.8 | 3.17 / 5.50 |

### 分类结果

| 类别 | C0 | E4 | E5 | E5 中位耗时 / Tokens / 模型·工具调用 |
|---|---:|---:|---:|---|
| `adapt_transfer` | 6/6 | 6/6 | 6/6 | 2032.1ms / 1269.7 / 1.00·3.33（C0: 3200.9ms / 8495.2 / 3.33·6.00） |
| `negative_transfer_trap` | 6/6 | 6/6 | 6/6 | 7799.2ms / 24846.0 / 5.33·7.67（C0: 7324.7ms / 17702.2 / 4.17·6.33） |

- E5 正向适配全程有效绑定并执行计划（6/6），效率显著优于 C0。
- E5 负向任务全部 `reject` + `clean_task_only`，但耗时与 Token 高于 C0；总体中位耗时/Token 略低于 C0 是正向适配拉动的结果。
- 36 条记录无禁止路径读取、无禁止答案术语、`deniedAccessAttempts=0`；E5 负向 6/6 必要文件读取全部成功。

## 边界

- 本轮执行一次，无重试；生产闭环结果受首个 seed 答案缺失 `reject writes` 影响，不能视为完整通过。
- 自动提炼轨道成功不等同于生产闭环成功；本轮 production experience、三 Workflow Claim 支持、positiveReuse/negativeTransfer/policyAudit 均未获得真实运行结论。
- 本轮未修改仓库代码或验收标准；未降低 CI 门槛；凭据未输出。
