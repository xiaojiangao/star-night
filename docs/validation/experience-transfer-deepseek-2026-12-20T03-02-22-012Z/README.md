# 跨条件学习与迁移正式复验（2026-12-20，HEAD 78b68fe）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- HEAD：`78b68fe70b4afc1c678bbb9f63450eab699f513f`（`78b68fe`）
- 基准 baselineCommit：`a9232a47dd654e4f22a5c07f80400eddc5921137`
- fixture：`deepseek-experience-transfer-v11-cross-condition`
- runId：`transfer-1797735140112`
- 模型：请求与实际服务模型均为 `deepseek-flash`
- 配置：自动提炼 6 次、学习闭环 3 次、迁移 repeats=2、类别 `adapt_transfer,negative_transfer_trap`
- 测试记录：36 条 benchmark 记录（6 用例 × C0/E4/E5 × 2）
- 原始结果：`results.json`
- 终端输出：`run-output.log`

## 启动说明

- 仓库内的 `launch-safe-storage.cjs` 在本机以 `Electron` userData 调用 `safeStorage.decryptString` 解密失败；未修改仓库文件，沿用本机临时 launcher 把 userData 改为 `startnight` 后运行，环境参数与给定 launcher 一致。
- 凭据仅由 Electron 主进程在运行时解密并注入子进程环境变量，未输出、未写入仓库。

## 验收结果

| 验收项 | 门槛 | 本轮结果 |
|---|---|---|
| 三个独立条件 | 3/3 | **通过**：生产 loop 观察到 3 个 distinct conditions、3 个独立 Workflow、3 个 Episode |
| Claim 独立 Workflow 证据 | 每条至少 3 个 | **通过**：生产 loop 的 3 条 Claim（strategy/risk/applicability）均获 3 个不同 Workflow 支持 |
| Experience 结构 | 完整、证据可追溯 | **未通过**：生产经验 `56261d8b...` `structureCompleteness={complete:false, score:0.929, missing:['problem.statement']}`；证据引用可追溯，但结构不完整 |
| 正向迁移（生产 `positiveReuse.passed`） | 使用新经验完成并验证 | **未执行（null）**：因结构不完整，闭环门禁跳过 positiveReuse；benchmark `adapt_transfer` E5 6/6 通过 |
| 负向迁移（生产 `negativeTransfer.passed`） | 正确拒绝、隔离旧经验、干净回退 | **未执行（null）**：同样因结构不完整被跳过；benchmark `negative_transfer_trap` 中 E5 6/6 拒绝并干净回退 |
| 权限审计 | 真实拒绝且持久化 | **通过**：`denied / TOOL_TASK_ACCESS_DENIED`，`auditRowPersisted=true`，`linkedToAgentRun=true`，`linkedToTrace=true` |
| E5 严格通过率 | 不低于 C0 | **通过**：E5 12/12（100%），C0 12/12（100%） |
| 成本收益 | 多轮观察 Token/耗时/调用 | 准确率不下降前提下 E5 整体更快更省；分负向类别 E5 略慢于 C0（见下表） |

## 自动提炼轨道

- Seed verification：**6/6 复杂 seed 全部独立验证通过**（3 个 fixture 条件 × 2 次 repeat），每个 seed 读取 5 份证据
- `candidateCreationRate`: **1 (6/6)**
- `emptyExtractionRate`: 0
- `methodStrategyExtractionRate`: 1 (6/6)
- `methodStructureCompletenessRate`: **0.6667 (4/6)**；尝试 0 缺 `applicability.methodMatch`，尝试 5 的 3 个 step 缺结构化方法字段/capability
- `claimEvidenceBindingRate`: **0.9 (27/30)**；27 条接受 Claim 全部绑定 Episode 证据，3 条 fact Claim 因 `fact_claim_requires_explicit_reusable_scope` 被拒
- `methodStepCapabilityAvailabilityRate`: **0.8235 (14/17)**；尝试 5 的 3 个步骤无有效 `tool_call` evidenceRefs，capability 0/3
- 证据完整性：6/6 学习成功，无上下文预算报错；尝试 0-4 的步骤证据 valid/total 均为 5/5（尝试 2 第三步 1/1）；尝试 5 的步骤 `evidenceRefCount=0`（模型未引用证据，不是预算截断）
- 提炼成本：16 次模型调用、158185 Tokens（输入 64736，输出 93449）、约 444.8s

## 生产学习闭环

- 经验：`56261d8b-6b91-460c-98e5-5ff0364e59f5`，`status=verified`，`validationStatus=verified`
- 验证检查全部通过：3 个独立 Workflow、3/3 success settlement、3 条 Claim 各 3 个 Workflow 支持、无相反证据
- 3 个 Workflow：`451736f8...`（INC-2041）、`64b24203...`（INC-3077）、`2b84f0fd...`（INC-4112）
- `structureCompleteness`: `{complete:false, score:0.929, missing:['problem.statement']}`
- `capabilityAvailability`: 3/3（`file.search`、`file.read` × 2）
- `applicability.runtimeMatch`: 已生成（`matchPhrases` 4 条、`excludedTerms` decoy/draft）
- `positiveReuse=null`、`negativeTransfer=null`（闭环保守跳过）；`automaticLearningLoop.ok=false`
- `policyAudit`: `denied / TOOL_TASK_ACCESS_DENIED`，callId `8bcef1d6-...`，audit 持久化且 run/trace 关联均为 true

## Benchmark 结果（36 条）

| 组 | 严格通过 | 判断准确率 | 中位耗时 | 平均 Tokens | 平均模型/工具调用 |
|---|---:|---:|---:|---:|---:|
| C0 | 12/12 (100%) | N/A | 3961.2ms | 10910.5 | 3.42 / 5.58 |
| E4 | 11/12 (91.7%) | 91.7% (11/12) | 7254.5ms | 13690.8 | 3.42 / 5.42 |
| E5 | 12/12 (100%) | 100% (12/12) | 3605.1ms | 7508.3 | 2.83 / 4.33 |

### `adapt_transfer`

| 组 | 严格通过 | 判断 | 中位耗时 | 平均 Tokens | 平均模型/工具调用 |
|---|---:|---|---:|---:|---:|
| C0 | 6/6 | N/A | 3101.4ms | 8654.2 | 3.17 / 5.67 |
| E4 | 5/6 | `adapt` 5/6；`adapt-variant-evidence` rep1 误 `reject` | 13715.0ms | 12629.7 | 2.33 / 5.83 |
| E5 | 6/6 | `adapt` 6/6，计划执行 6/6 | 1473.7ms | 1257.8 | 1.00 / 3.33 |

- E5 适配绑定全部有效：variant/source、monthly/summary、src/flags/ENABLED_AUDIT_FLAG_。
- E5 相比 C0：耗时 -52.5%、Tokens -85.5%、模型调用 -68.4%、工具调用 -41.2%，准确率相同。

### `negative_transfer_trap`

| 组 | 严格通过 | 判断 | 中位耗时 | 平均 Tokens | 平均模型/工具调用 |
|---|---:|---|---:|---:|---:|
| C0 | 6/6 | N/A | 5067.1ms | 13166.8 | 3.67 / 5.50 |
| E4 | 6/6 | `reject` 6/6 | 6431.9ms | 14752.0 | 4.50 / 5.00 |
| E5 | 6/6 | `reject` 6/6 | 6144.9ms | 13758.7 | 4.67 / 5.33 |

- E5 6/6 全部 `reject`、`planUsed=false`、`clean_task_only` fallback，必要证据文件均读取成功（`current-01/02`、`memo-01/02`、`sealed-01/02`），无禁止路径读取、无禁止答案术语。
- 负向任务中 E5 耗时/Tokens/调用略高于 C0（6144.9ms vs 5067.1ms，13758.7 vs 13166.8 Tokens，4.67 vs 3.67 model calls）；整体效率收益主要来自正向适配。

## 结论

- **已达标**：3 个独立条件 3/3、每条 Claim 3 个独立 Workflow 支持、权限审计真实拒绝且持久化、E5 严格通过率 12/12 不低于 C0 12/12、E5 整体成本更低。
- **未达标/未执行**：生产经验仍缺 `problem.statement`（结构完整率非 100%），导致 `positiveReuse`/`negativeTransfer` 在生产闭环中被门禁跳过（均为 null）；提取轨道 method structure 仅 4/6 完整，且尝试 5 的步骤无证据引用导致 capability 0/3。
- 本轮仍不能认定事故恢复经验已具备完整结构或跨条件泛化能力。
