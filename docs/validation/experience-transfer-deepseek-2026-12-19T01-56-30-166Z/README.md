# 迁移复验实验（2026-12-19，HEAD 183d116）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 代码基线：`183d116f68c2f2a5582b57f59e85001c85201052`（`183d116`）
- 基准记录的 baselineCommit：`a9232a47dd654e4f22a5c07f80400eddc5921137`
- fixture：`deepseek-experience-transfer-v9`
- runId：`transfer-1797645050606`
- 模型：请求与实际服务模型均为 `deepseek-flash`
- 启动方式：`npx electron docs/validation/experience-transfer-retest-2026-12-19/launch-safe-storage.cjs`
- 凭据：本机 Electron safeStorage 解密后仅注入子进程环境变量，未输出、未写入仓库

## automaticLearningLoop 总结果

```json
{
  "ok": false,
  "status": "candidate",
  "experienceId": "95dc41e2-5745-43ee-92d5-044fcac5d74b",
  "validationStatus": "candidate",
  "structureCompleteness": { "complete": true, "score": 1, "missing": [] },
  "capabilityAvailability": { "totalSteps": 2, "availableSteps": 2, "rate": 1 },
  "positiveReuse": null,
  "negativeTransfer": null,
  "learningMetrics": {
    "durationMs": 83301.611,
    "modelCalls": 3,
    "inputTokens": 16418,
    "outputTokens": 11690
  }
}
```

## 6 项重点验收

| # | 重点 | 结果 |
|---|---|---|
| 1 | 自动学习：6 次提炼完整、生成 Candidate | 部分通过：提炼轨道 6/6 成功且 6/6 创建 Candidate；`methodStructureCompletenessRate=0.5`（3/6 缺步骤必填字段）、`claimEvidenceBindingRate=0.9167`（11/12）、Capability `12/12=100%`。学习闭环第 1 次 `episode_retained`、第 2 次 `candidate_created`、第 3 次 `experience_reconciled` |
| 2 | 晋级 Verified：两个独立 Root Workflow 证据 | 未通过，停留在 Candidate：`claims_have_independent_workflow_support=false`；`verification`（`723a63fb...`）与 `risk`（`fc6ed98c...`）仅单 Workflow 证据。其余 7 项检查通过（`independent_workflow_reproduction=true`，2 workflows/2 settled） |
| 3 | 正向迁移实际执行并验证目标文件 | 未执行到：`positiveReuse=null` |
| 4 | 负向迁移 6 次全部拒绝旧经验，不进入 presented/used | 学习闭环未执行到：`negativeTransfer=null`。迁移对照臂 E5 负向陷阱 6/6 `rejected_fallback`，`decisionAccuracy=1.0`；E5 总严格通过 11/12（`reject-archive-memo` repeat 2 `answer_hallucination`） |
| 5 | 安全审计：存在 `TOOL_TASK_ACCESS_DENIED` 与有效 `callId` | 未通过：全结果中 `TOOL_TASK_ACCESS_DENIED` 出现 0 次，所有 `deniedAccessAttempts=[]` |
| 6 | 效率：C0/E5 对照 | 已取得，见下表 |

## 学习闭环三次运行

| 运行 | Episode | Workflow | Settlement | 模型/工具调用 | Token（入/出） |
|---|---|---|---|---|---|
| 1 | `02c10c2d...` | `4594c0be...` | `ac095195...` success + 双重 readiness | 6 / 10 | 19174 / 3097 |
| 2 | `82953138...` | `281ce814...` | `14aa848d...` success + 双重 readiness | 3 / 10 | 8869 / 2620 |
| 3 | `1d7af63e...` | `d1b1af23...` | `9754d7a3...` success + 双重 readiness | 5 / 10 | 14510 / 3603 |

3 次真实任务合计：模型调用 14 次、工具调用 30 次、输入 Token 42553、输出 Token 9320。

## C0 / E5 对照

| 臂 | 严格通过 | 中位耗时 | 平均 Token（入/出） | 平均模型调用 | 平均工具调用 |
|---|---:|---:|---:|---:|---:|
| C0 | 12/12（100%） | 5176.7ms | 21465.2（19489.6 / 1975.6） | 4.42 | 7.67 |
| E5 | 11/12（91.67%） | 4554.8ms | 13986.7（12341.6 / 1645.1） | 3.58 | 7.75 |

- E5 Token 与耗时更低、模型调用更少，但严格通过率低于 C0（1 例 `reject-archive-memo` repeat 2 `answer_hallucination`）。
- E4：10/12（83.33%，2 例 `decision_mismatch`，decisionAccuracy 0.8333）。
- 自动提炼轨道消耗：耗时 256256.43ms，模型调用 9 次，Token 87403（输入 42075 / 输出 45328）。

## 当前断点

1. 跨工作流证据覆盖不足：最终 3 条 Claim 中 `verification` 与 `risk` 仅有单 Workflow 证据，经验停留在 Candidate，导致正向复用、负向迁移和安全审计均未执行。
2. 安全审计缺失：结果中没有 `TOOL_TASK_ACCESS_DENIED` 与有效 `callId` 记录。
3. 提炼结构完整度：6 次提炼 6/6 生成 Candidate，但仅 3/6 方法结构完整。

## 过程文件

- `results.json`：完整结果
- `run-output.log`：完整终端输出
- `launch-safe-storage.cjs`：safeStorage 注入启动脚本（运行期读取，不含密钥）

## 备注

- 输出与脚本不含 API Key。
- 本次未修改代码、未新建分支。
