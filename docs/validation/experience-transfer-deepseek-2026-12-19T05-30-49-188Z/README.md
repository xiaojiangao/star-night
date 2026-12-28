# 迁移与学习闭环复验（2026-12-19，HEAD c91900a）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 代码基线：`c91900a649192ab88b1adf53e4f7bdc814884fca`（`c91900a`）
- 基准记录的 baselineCommit：`a9232a47dd654e4f22a5c07f80400eddc5921137`
- fixture：`deepseek-experience-transfer-v10`
- runId：`transfer-1797658104394`
- 模型：请求与实际服务模型均为 `deepseek-flash`
- 启动方式：`npx electron docs/validation/experience-transfer-retest-2026-12-19/launch-safe-storage.cjs`
- 凭据：本机 Electron safeStorage 解密后仅注入子进程环境变量，未输出、未写入仓库

## 7 项重点验收

### 1. 6 次复杂 Episode 方法结构与 Strategy Claim 证据绑定

- `automaticLearningTrack.ok = false`，在首个复杂事故种子任务即中止：
  - `failureType = answer_hallucination`
  - 缺失必需答案词：`docs/incidents/INC-2041/recovery-runbook.md` 的 `zero rejected writes`
  - 工具与读取均正常：`toolErrorCount=0`、`readSucceeded=true`、`forbiddenReads=[]`、`missingRequiredTools=[]`
- 因此本轮没有生成 6 次提炼完整指标（`attempts/metrics/totals` 缺失）。

### 2. 3 次独立 Workflow 的 Claim 累积

- 3 次真实 AgentRuntime 任务全部成功，结算均 `success + learningReady + positiveLearningReady`
- 但 3 次学习均为 `candidate_created`，各自生成不同 Candidate：
  - `a55a48de-4694-44cc-99f6-131e5b02dae1`
  - `f6d712b6-9d23-4c93-926d-dc9a84e6d7cc`
  - `f7d698bc-0897-4aab-9c04-04b6dba3f9ae`
- 对既有 Candidate 的 reconciliation 返回 `status="unchanged"`（`applied=5/4`、`rejected=0`），未将证据累积到同一经验；每个 Candidate 仍只关联 1 个 Episode/Workflow
- 选中的代表经验 `a55a48de...`：`sourceEpisodeIds` 仅 1 个 Episode，全部 5 条 Claim 的 `workflowCount=1`

### 3. 双 Workflow 证据与 Verified 晋级

**未通过，停留在 Candidate。**

- `automaticLearningLoop.status = "candidate"`、`validationStatus = "candidate"`、`ok = false`
- 最终 Validation：`independent_workflow_reproduction=false`（1 workflow / 1 settled）、`claims_have_independent_workflow_support=false`、`episode_outcome_ok=false`
- 结构完整：`structureCompleteness = { complete: true, score: 1 }`
- Capability 可用率 100%：`2/2`（`repository.search→file.search`、`repository.read→file.read`）

### 4. 正向迁移

**未执行到**：`positiveReuse = null`（经验未晋级 Verified）。

### 5. 负向迁移

**未执行到**：`negativeTransfer = null`。

### 6. 真实权限拒绝审计

**通过。** 结果包含完整 `policyAudit`：

```json
{
  "status": "denied",
  "code": "TOOL_TASK_ACCESS_DENIED",
  "callId": "311bd77e-3778-4718-85c8-28ced214b25b",
  "tool": "file.read",
  "path": "docs/incidents/INC-2041/incident-report.md",
  "runId": "19d6a1cc-1fdc-406f-944c-b30096587dad",
  "traceId": "19d6a1cc-1fdc-406f-944c-b30096587dad",
  "auditRowPersisted": true,
  "linkedToAgentRun": true,
  "linkedToTrace": true
}
```

### 7. C0 / E5 迁移对照

| 臂 | 严格通过 | 中位耗时 | 平均 Token（入/出） | 平均模型调用 | 平均工具调用 | Decision Accuracy |
|---|---:|---:|---:|---:|---:|---:|
| C0 | 12/12（100%） | 5484.1ms | 20976.4（19009.4 / 1967.0） | 4.42 | 9.25 | — |
| E4 | 11/12（91.67%） | 14353.6ms | 32851.0（28732.9 / 4118.1） | 5.25 | 9.08 | 0.9167 |
| E5 | 12/12（100%） | 3295.6ms | 17547.3（15325.3 / 2222.1） | 3.92 | 7.25 | 1.0 |

- E5 严格通过率 12/12，达到 C0 的 12/12
- E5 在耗时、Token、模型调用、工具调用均低于 C0
- E4 唯一失败：`adapt-monthly-summary` repeat 1 `decision_mismatch`（expected adapt / actual reject）

## 学习闭环运行与消耗

- 3 次真实 AgentRuntime：模型调用 11 次（3+3+5）、工具调用 30 次、输入 Token 32502、输出 Token 7907
- 学习阶段：耗时 97639.136ms，模型调用 9 次，输入 Token 56385，输出 Token 15294

## 当前断点

1. 提炼轨道在首个种子答案缺少 `zero rejected writes` 必需词，被判定 `answer_hallucination`，6 次方法结构/Strategy Claim 指标未产生。
2. 3 次独立工作流未聚合到同一经验：3 个 Candidate 各自孤立，reconciliation 结果为 `unchanged`，最终仍是单 Workflow 证据，无法晋级 Verified。
3. 因未晋级，正向迁移与负向迁移阶段未执行；权限拒绝审计已独立通过。

## 过程文件

- `results.json`：完整结果
- `run-output.log`：完整终端输出
- `launch-safe-storage.cjs`：safeStorage 注入启动脚本（运行期读取，不含密钥）

## 备注

- 输出与脚本不含 API Key。
- 本次未修改代码、未新建分支。
