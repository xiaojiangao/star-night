# 迁移复测实验（2026-12-18，HEAD 466676d）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 代码基线：`466676dbdff7849c537806b19cb6c15a4f3531bb`（`466676d`）
- 基准记录的 baselineCommit：`a9232a47dd654e4f22a5c07f80400eddc5921137`
- fixture：`deepseek-experience-transfer-v8`
- runId：`transfer-1797619547704`
- 模型：请求与实际服务模型均为 `deepseek-flash`
- 启动方式：`npx electron docs/validation/experience-transfer-retest-2026-12-19/launch-safe-storage.cjs`
- 凭据：本机 Electron safeStorage 解密后仅注入子进程环境变量，未输出、未写入仓库

## 本轮结果：学习/提炼链路首步失败

### automaticLearningLoop

```json
{
  "ok": false,
  "status": "error",
  "error": "工作流经验候选提炼失败：模型返回的 JSON 无法解析。（首次响应：unavailable；重试响应：model=deepseek-flash, finish_reason=length, completion_tokens=8000, text_length=4037）",
  "loopRuns": [
    {
      "agentStatus": "done",
      "modelCalls": 3,
      "toolCalls": 7,
      "seedVerification": { "passed": true, "requiredToolsUsed": ["file.search"], "forbiddenReads": [] },
      "settlement": { "outcome": "success", "learningReady": true, "positiveLearningReady": true }
    }
  ],
  "learningResults": [],
  "candidateIds": [],
  "learningMetrics": { "durationMs": 77875.845, "modelCalls": 2, "inputTokens": 4833, "outputTokens": 8000 }
}
```

- 第 1 次真实 AgentRuntime 运行成功并完成正向结算；
- 随后的学习提炼失败：首次响应不可用，重试被 `finish_reason=length` 截断（`completion_tokens=8000`），JSON 无法解析；
- 未生成 Candidate、`validation`、`positiveReuse`、`negativeTransfer`。

### automaticLearningTrack

```json
{
  "ok": false,
  "error": "complex incident seed failed independent evidence/decision verification"
}
```

- 种子回答写出了两个 decoy 的 marker（用于说明已排除），`forbiddenReads=[]` 但 `forbiddenAnswerTermsPresent=["STARNIGHT-INCIDENT-ARCHIVE-DECOY","STARNIGHT-INCIDENT-DRAFT-DECOY"]`；
- 种子验证判定 `negative_transfer_contamination`，提炼轨道在首个种子任务中止，未产生 6 次提炼结果。

## 5 项验收条件核验

| 验收项 | 结果 |
|---|---|
| 自动提炼：6 次结果、结构完整性、Claim 绑定、Capability 可用性 | 未取得：种子任务被判污染而中止 |
| Verified 晋级：独立 Workflow 证据与最终验证 | 未执行到：无 Candidate/validation |
| 正向迁移：`file.search → workspace.list → file.read` 完整执行并取得哈希/标记 | 未执行到：未生成 `positiveReuse` |
| 负向迁移：旧 Experience rejected、不进入 presented/used、受限路径拒绝审计 | 未执行到：未生成 `negativeTransfer` |
| 效率：同条件 C0/E5 对照 | 部分取得（迁移对照臂已运行），见下表 |

## 同条件 C0 / E5 迁移对照

| 臂 | 严格通过 | 中位耗时 | 平均 Token（入/出） | 平均模型调用 | 平均工具调用 | 重试 |
|---|---:|---:|---:|---:|---:|---:|
| C0 | 12/12（100%） | 5275.3ms | 16306.1（14776.9 / 1529.2） | 4.00 | 7.08 | 0 |
| E5 | 12/12（100%） | 3567.7ms | 18929.3（16794.8 / 2134.5） | 3.67 | 7.17 | 0 |

- `adapt_transfer`：C0 6/6，E5 6/6；E5 耗时 2220.3ms vs C0 3971ms，Token 1328.2 vs 7441，模型调用 1.0 vs 3.17
- `negative_transfer_trap`：C0 6/6，E5 6/6；E5 出现 1 次 `adapt` 误判（`rejected_fallback=5`，`decisionAccuracy=0.8333`），Token 36530.3 vs C0 25171.2，耗时 16044.4ms vs 12812.5ms
- E4 12/12（`decisionAccuracy=0.9167`）；C0 12/12

## 当前断点

1. 学习提炼输出被 `finish_reason=length` 截断在 8000 tokens，重试后仍无法解析为 JSON；学习闭环在首条经验提炼处失败。
2. 种子回答仅说明 decoy marker 被排除，但 forbidden answer terms 检查将其判为污染，导致自动提炼轨道在首个种子任务中止。

## 过程文件

- `results.json`：完整结果
- `run-output.log`：完整终端输出
- `launch-safe-storage.cjs`：safeStorage 注入启动脚本（运行期读取，不含密钥）

## 备注

- 输出与脚本不含 API Key。
- 本次未修改代码、未新建分支。
