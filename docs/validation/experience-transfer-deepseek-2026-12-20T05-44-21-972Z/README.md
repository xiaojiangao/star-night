# 跨条件学习与迁移阶段实验（2026-12-20，HEAD c3a90b5）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- HEAD：`c3a90b5f9f48517a218aa52755c9d0cb5b692f55`（`c3a90b5`）
- 基准 baselineCommit：`a9232a47dd654e4f22a5c07f80400eddc5921137`
- fixture：`deepseek-experience-transfer-v11-cross-condition`
- runId：`transfer-1797744739427`
- 模型：请求与实际服务模型均为 `deepseek-flash`
- 配置：自动提炼 6 次、学习闭环 3 次、迁移 repeats=1、类别 `adapt_transfer,negative_transfer_trap`
- 测试记录：18 条 benchmark 记录（6 用例 × C0/E4/E5 × 1 次）
- 原始结果：`results.json`
- 终端输出：`run-output.log`

## 启动说明

- 仓库的 `scripts/launch-experience-transfer-deepseek-safe-storage.cjs` 在本机以 `~/.startnight` 作为 userData 调用 safeStorage 解密失败（不可解密当前 `providers.json` 密文）；未修改仓库文件，使用 `.startnight/` 临时副本将 userData 指向本机实际可解密的 `startnight` userData，其余检查（分支、工作区干净、HEAD=`c3a90b5`、参数）与脚本保持一致后运行。
- 凭据仅在 Electron 运行时解密并注入子进程环境变量，未输出、未写入仓库。

## 验收结果

| 验收项 | 门槛 | 本轮结果 |
|---|---|---|
| Seed verification（自动提炼轨道） | 6 次覆盖三个条件 | **通过 6/6**：3 个跨条件 fixture 各 2 次均独立验证通过，均读取 5 份证据 |
| 生产学习闭环 seed | 3 个独立 Workflow | **通过**：3 个 fixture 均 `seedPassed=true` 且结算 `success + learningReady + positiveLearningReady` |
| `problem.statement` | 有证据支持 | **通过**：自动提炼 6/6 候选 method 结构完整（score 1）；生产候选 `e77649d1...` `structureCompleteness.complete=true, score=1` |
| 经验步骤与证据引用 | 完整、有效 | **通过（结构）**：生产经验 4 个步骤，Capability 4/4（`repository.search/read`），步骤均含有效 evidenceRefs；提炼轨道 16/16 步骤 Capability 可用，无上下文预算丢失 |
| 三个独立 Workflow 支持每条 Claim | 每条至少 3 个 | **未通过**：`crossConditionValidation.passed=false`；生产经验仅 2 个 source Episode（`sourceEpisodeCount=2`），5 条 Claim 的支持 Workflow 数为 `1/2/2/1/1`，没有一条达到 3 个；经验停留在 `candidate`，`validationStatus=candidate` |
| 正向复用 | 使用新经验完成并验证 | **生产 `positiveReuse=null`（未执行）**：经验未晋升 `verified`，闭环门禁跳过；benchmark E5 `adapt_transfer` 3/3 严格通过 |
| 负向迁移 | 拒绝、隔离、干净回退 | **生产 `negativeTransfer=null`（未执行）**：经验未 verified；benchmark E5 `negative_transfer_trap` 3/3 拒绝、clean fallback、必要读取全部成功 |
| 权限审计 | 真实拒绝且持久化 | **通过**：`TOOL_TASK_ACCESS_DENIED`，auditRow 持久化且 `linkedToAgentRun=true`、`linkedToTrace=true` |
| E5 严格通过率 | 不低于 C0 | **通过**：E5 6/6 (100%) = C0 6/6 (100%)；E4 6/6 |
| 成本/耗时 | 观察值（暂不做完整多轮验收） | **整体未体现收益**：E5 中位耗时/Token 均高于 C0；正向适配 E5 明显更省，但负向任务 E5 耗时/Token 更高 |

## 生产学习闭环详情

- 三个独立条件与 Workflow：
  - INC-2041：`2a62a1d0-...`，seedPassed=true，settlement success
  - INC-3077：`7e7d21bc-...`，seedPassed=true，settlement success
  - INC-4112：`c1fc87ab-...`，seedPassed=true，settlement success
- 学习结果：
  - 第 1 个 Workflow：`episode_retained` / `not_candidate`，未创建 Candidate
  - 第 2 个 Workflow：创建 Candidate `e77649d1-e521-416a-b984-d49de02f4274`，`candidate_created`
  - 第 3 个 Workflow：`experience_reconciled`，仍为 `candidate`
- 最终经验 `e77649d1...`：
  - `status=candidate`、`validationStatus=candidate`
  - `sourceEpisodeIds` 仅 2 个：`9f9c04d6...`、`5083f2ff...`
  - 5 条 Claim（1 causal、3 strategy、1 verification），支持 Workflow 数分别为 1、2、2、1、1
  - `independent_workflow_reproduction` 与 `claims_have_independent_workflow_support` 检查失败
  - `structureCompleteness={complete:true, score:1}`、Capability 4/4
  - `positiveReuse=null`、`negativeTransfer=null`（因 Candidate 未 Verified 被门禁跳过）
- `automaticLearningLoop.ok=false`（状态 `candidate`，`crossConditionValidation.passed=false`）
- `policyAudit`：`denied / TOOL_TASK_ACCESS_DENIED`，callId `50ce31aa-...`，run/trace 关联均为 true

## 自动提炼轨道详情

- Seed verification：6/6 通过
- `candidateCreationRate`: **1 (6/6)**
- `emptyExtractionRate`: 0
- `methodStrategyExtractionRate`: **1 (6/6)**
- `methodStructureCompletenessRate`: **1 (6/6)**（所有候选 method 结构完整）
- `claimEvidenceBindingRate`: **0.9231 (24/26)**；2 条 fact Claim 因 `fact_claim_requires_explicit_reusable_scope` 被拒
- `methodStepCapabilityAvailabilityRate`: **1 (16/16)**
- 提炼成本：17 次模型调用、132413 Tokens（输入 55786，输出 76627）、约 540.6s
- 无上下文预算错误；步骤有效 evidenceRefs 分别为尝试 0（5/5×2）、尝试 1（5/5×2）、尝试 2（5/5、4/4、1/1）、尝试 3（5/5×3）、尝试 4（5/5×3）、尝试 5（6/6、5/5、2/2）

## Benchmark 结果（18 条）

| 组 | 严格通过 | 判断准确率 | 中位耗时 | 平均 Tokens | 平均模型/工具调用 |
|---|---:|---:|---:|---:|---:|
| C0 | 6/6 (100%) | N/A | 3805.3ms | 7982.5 | 3.00 / 4.83 |
| E4 | 6/6 (100%) | 100% (6/6) | 14020.2ms | 13853.0 | 3.17 / 5.33 |
| E5 | 6/6 (100%) | 100% (6/6) | 4255.4ms | 9916.5 | 3.00 / 4.67 |

### 分类结果

| 类别 | C0 | E4 | E5 | E5 中位耗时 / Tokens / 模型·工具 |
|---|---:|---:|---:|---|
| `adapt_transfer` | 3/3 | 3/3 | 3/3 | 1850.9ms / 1207.7 / 1.00·3.33（C0: 3743.2ms / 6807.3 / 3.00·5.33） |
| `negative_transfer_trap` | 3/3 | 3/3 | 3/3 | 7805.0ms / 18625.3 / 5.00·6.00（C0: 4760.2ms / 9157.7 / 3.00·4.33） |

- E5 正向适配 3/3 语义绑定有效（variant/source、monthly/summary、flags/ENABLED_AUDIT_FLAG_），计划执行 3/3。
- E5 负向任务 3/3 正确 `reject`、`planUsed=false`、`clean_task_only`，必要文件（current/memo/sealed）均读取成功且答案含 marker/路径；无禁止路径读取、无禁止答案术语、`deniedAccessAttempts=0`。
- 单项成本结论：正向适配 E5 比 C0 更省；负向任务 E5 比 C0 更慢、Token 更多；本轮 repeats=1 下 E5 整体不具成本优势，且暂不做完整多轮性能收益验收。

## 当前真实断点

1. 生产闭环没有把 3 个工作流都纳入最终经验：第一个条件（INC-2041）的自动化学习结果是 `episode_retained/not_candidate`，最终经验仅有 2 个 source Episode，Claim 证据支持最高 2 个 Workflow，未达到每条 Claim 3 个独立 Workflow 的门槛，经验保持 `candidate`，导致 `positiveReuse`/`negativeTransfer` 未执行。
2. 本轮 benchmark 迁移全部通过，但生产经验的跨条件闭环与正向/负向复用尚未闭环；不能仅凭 benchmark E5 6/6 认定生产经验已经通过验收。
3. 未降低任何验收门槛或修改业务代码；仓库 launcher 的 userData 兼容问题仅在本机临时副本处理，仓库未改动。
