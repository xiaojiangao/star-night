# 跨条件学习闭环复验（2026-12-19，HEAD 28b29e4）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 代码基线：`28b29e452a55195e9fdeb0d6cc657c89aec25fbf`（`28b29e4`）
- 基准记录的 baselineCommit：`a9232a47dd654e4f22a5c07f80400eddc5921137`
- fixture：`deepseek-experience-transfer-v11-cross-condition`
- runId：`transfer-1797684423594`
- 模型：请求与实际服务模型均为 `deepseek-flash`
- 启动方式：`npx electron docs/validation/experience-transfer-retest-2026-12-19/launch-safe-storage.cjs`
- 凭据：本机 Electron safeStorage 解密后仅注入子进程环境变量，未输出、未写入仓库

## 验收结果

### 1. 三个条件都产生独立 Episode 和成功 Root Workflow

**未通过：仅完成第 1 个条件，第 2 个条件独立验证失败。**

- 第 1 个条件 `not-null-schema-without-tested-down-migration`（INC-2041）：Episode `89038210-63d0-4f61-a2ca-2de5584a9a72`，Workflow `63da9f7a-a107-4f92-8eb5-2af061b66484`，`agentStatus=done`，seedPassed=true，settlement `outcome=success`、`learningReady=true`、`positiveLearningReady=true`
- 第 2 个条件 `signing-key-rotation-with-backward-compatible-token-validation`（INC-3077）：Episode `0ba8731c-5fc8-4bd0-8975-287be6c3165f` 的只读种子未通过独立验证，脚本拒绝 positive settlement 并中止：

```text
read-only seed failed independent verification; refusing positive settlement
```

- 失败类型 `answer_hallucination`：`recovery-runbook.md` 缺少必需答案词 `authentication success`；工具读取均成功（`toolErrorCount=0`、`readSucceeded=true`），`forbiddenReads=[]`
- 第 3 个条件（INC-4112）未执行到；`policyAudit=null`

### 2. 每条 Claim 三个不同 Workflow 独立支持才晋级 Verified

**未通过。** 当前唯一 Candidate `7d58b9a5-1b6f-4ccc-81eb-81ba3ec7ee77`（4 条 Claim）仅关联 1 个 Episode/Workflow；`requiredWorkflowCount=3`，全部 Claim 的 `missingWorkflowCount=2`；`independent_workflow_reproduction=false`、`claims_have_independent_workflow_support=false`、`episode_outcome_ok=false`。

### 3. 自动提炼形成完整条件化决策经验

**未完成。** 仅第 1 次学习 `candidate_created`；由于第 2 个种子验证失败，后续学习未执行。提炼轨道 `automaticLearningTrack.ok=false`，同样在 INC-3077 种子报告 `answer_hallucination`（缺少 `authentication success`），6 次提炼汇总未产出。

### 4. 正向迁移与负向迁移

**未执行到。** 经验停留在 Candidate，结果中没有 `positiveReuse`、`negativeTransfer` 字段。

### 5. 真实工具访问拒绝及审计关联

**未执行到。** `policyAudit=null`；本轮没有 `TOOL_TASK_ACCESS_DENIED` 记录。

### 6. E5 严格通过率与效率

| 臂 | 严格通过 | 中位耗时 | 平均 Token（入/出） | 平均模型调用 | 平均工具调用 | Decision Accuracy |
|---|---:|---:|---:|---:|---:|---:|
| C0 | 12/12（100%） | 5637.0ms | 18218.9（16478.8 / 1740.2） | 4.25 | 6.67 | — |
| E4 | 11/12（91.67%） | 13286.9ms | 23137.5（19425.0 / 3712.5） | 4.25 | 7.58 | 0.9167 |
| E5 | 12/12（100%） | 6143.4ms | 9957.3（8464.5 / 1492.8） | 3.17 | 5.08 | 1.0 |

- E5 严格通过率 12/12 = C0 12/12
- E5 Token（9957.3）、模型调用（3.17）、工具调用（5.08）均低于 C0（18218.9 / 4.25 / 6.67）
- E5 中位耗时 6143.4ms 高于 C0 5637.0ms，耗时未改善
- E4 1 例 `decision_mismatch`

## 学习闭环消耗

- 已执行的 1 次种子：模型调用 7 次、工具调用 10 次、输入 Token 27545、输出 Token 3560
- 学习闭环：耗时 66771.577ms，模型调用 1 次，输入 Token 6051，输出 Token 7392

## 当前断点

1. INC-3077 条件的种子回答缺少必需要求词 `authentication success`，被独立验证判为 `answer_hallucination`，导致第 2 个 Root Workflow 未建立，学习闭环中止；仅第 1 个条件完成，未达到三条件、三 Workflow 的晋级门槛。
2. 提炼轨道在同一 INC-3077 种子同样失败，6 次提炼汇总未产出。
3. 经验停留在 Candidate，正向/负向迁移与权限拒绝审计均未执行。

## 过程文件

- `results.json`：完整结果
- `run-output.log`：完整终端输出
- `launch-safe-storage.cjs`：safeStorage 注入启动脚本（运行期读取，不含密钥）

## 备注

- 输出与脚本不含 API Key。
- 本次未修改代码、未新建分支、未手动修改结果。
