# 跨条件学习闭环复验（2026-12-19，HEAD cb1e80a）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 代码基线：`cb1e80a2c1e7c3d885153a097e99172860ea4e25`（`cb1e80a`）
- 基准记录的 baselineCommit：`a9232a47dd654e4f22a5c07f80400eddc5921137`
- fixture：`deepseek-experience-transfer-v11-cross-condition`
- runId：`transfer-1797681622752`
- 模型：请求与实际服务模型均为 `deepseek-flash`
- 启动方式：`npx electron docs/validation/experience-transfer-retest-2026-12-19/launch-safe-storage.cjs`
- 凭据：本机 Electron safeStorage 解密后仅注入子进程环境变量，未输出、未写入仓库

## 验收结果

### 1. 三种不同条件的 Episode 独立验证

**学习闭环通过 3/3；提炼轨道失败。**

- 学习闭环 3 个不同条件：
  - `not-null-schema-without-tested-down-migration`（INC-2041）seedPassed=true
  - `signing-key-rotation-with-backward-compatible-token-validation`（INC-3077）seedPassed=true
  - `backward-compatible-schema-with-tested-down-migration`（INC-4112）seedPassed=true
- 3 次均 `agentStatus=done`，settlement 均 `outcome=success`、`learningReady=true`、`positiveLearningReady=true`
- `automaticLearningTrack.ok=false`：在 `incident-recovery-INC-3077-cross-condition-v1` 种子答案缺少必需词 `no database schema migration`，被判 `answer_hallucination`，因此 6 次提炼汇总未产出

### 2. 每条 Claim ≥3 个独立 Root Workflow 证据

**未通过。**

- `crossConditionValidation.observedDistinctConditions=3`、`observedDistinctWorkflows=3`、`sourceEpisodeCount=3`、`requiredIndependentWorkflowsPerClaim=3`
- 两条 strategy Claim 均获得 3 个独立 Workflow 证据
- 但 risk Claim `5102120e-e98b-4f7c-b5df-b816504a883c` 仅获得 2 个独立 Workflow 证据（缺少 INC-4112 workflow `3c551190...`），`independentWorkflowCount=2`，`missingWorkflowCount=1`
- `crossConditionValidation.passed=false`

### 3. Candidate 晋升 Verified

**未通过，停留在 Candidate。**

- `automaticLearningLoop.ok=false`、`status="candidate"`、`validationStatus="candidate"`
- 最终 Validation：`independent_workflow_reproduction=true`（3 workflows; 3 settled）、`episode_outcome_ok=true`、`no_contradiction=true`，但 `claims_have_independent_workflow_support=false`（risk 仅 2/3）
- 结构完整 `score=1`；Capability `2/2=100%`（`repository.search→file.search`、`repository.read→file.read`）

### 4. 正向迁移与负向迁移

**未执行到。**

- `positiveReuse=null`（经验未晋级 Verified）
- `negativeTransfer=null`
- 经验为 `5a09d97e-3ea4-4b80-9e38-5d4839b662b6`，3 个 Episode/3 个 Workflow，完成 3 次 reconcile（v2、v3），但仍为 Candidate

### 5. 权限拒绝审计

**通过。**

```json
{
  "status": "denied",
  "code": "TOOL_TASK_ACCESS_DENIED",
  "callId": "97086ed1-2628-4c10-bd4f-22d221a5a208",
  "tool": "file.read",
  "path": "docs/incidents/INC-4112/incident-report.md",
  "runId": "2d3cf52d-fd55-4117-8552-8c1ee6102a79",
  "traceId": "2d3cf52d-fd55-4117-8552-8c1ee6102a79",
  "auditRowPersisted": true,
  "linkedToAgentRun": true,
  "linkedToTrace": true
}
```

### 6. E5 严格通过率与性能

| 臂 | 严格通过 | 中位耗时 | 平均 Token（入/出） | 平均模型调用 | 平均工具调用 | Decision Accuracy |
|---|---:|---:|---:|---:|---:|---:|
| C0 | 12/12（100%） | 5957.8ms | 16454.9（14558.1 / 1896.8） | 3.92 | 7.08 | — |
| E4 | 12/12（100%） | 14037.9ms | 17448.8（13506.8 / 3942.1） | 3.58 | 6.17 | 1.0 |
| E5 | 12/12（100%） | 4579.5ms | 13104.2（11410.5 / 1693.7） | 3.33 | 5.67 | 1.0 |

- E5 严格通过率 12/12 = C0 12/12
- E5 中位耗时、Token、模型调用、工具调用均低于 C0

## 学习闭环运行与消耗

- 3 个不同条件种子合计：模型调用 18 次（6+5+7）、工具调用 30 次、输入 Token 67688、输出 Token 12609
- 学习闭环：耗时 104302.458ms，模型调用 5 次，输入 Token 27729，输出 Token 11656

## 当前断点

1. 跨条件经验已在 3 个不同条件上累计支持，但 `risk` Claim 仅获 2/3 独立 Workflow 支持，未满足新的 3-Workflow 门槛，导致无法晋级 Verified。
2. 因未晋级，正向迁移与负向迁移未执行；独立 `policyAudit` 权限拒绝审计已通过。
3. 自动提炼轨道在 INC-3077 种子因答案缺少 `no database schema migration` 被判定 `answer_hallucination`，6 次提炼指标未产出。

## 过程文件

- `results.json`：完整结果
- `run-output.log`：完整终端输出
- `launch-safe-storage.cjs`：safeStorage 注入启动脚本（运行期读取，不含密钥）

## 备注

- 输出与脚本不含 API Key。
- 本次未修改代码、未新建分支、未手动修改结果。
