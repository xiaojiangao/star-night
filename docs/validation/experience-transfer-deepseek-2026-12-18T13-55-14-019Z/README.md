# 自动学习闭环 + 迁移实验（2026-12-18）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 代码基线：`e82de5b05db05b6f019367f16058d90f052f650b`（`e82de5b`）
- fixture：`deepseek-experience-transfer-v8`
- runId：`transfer-1797601764074`
- 模型：请求与实际服务模型均为 `deepseek-flash`
- 配置：`STARTNIGHT_LEARNING_LOOP_REPEATS=3`、`STARTNIGHT_LEARNING_EXTRACTION_REPEATS=6`、`STARTNIGHT_TRANSFER_REPEATS=2`、`STARTNIGHT_TRANSFER_CATEGORIES=adapt_transfer,negative_transfer_trap`
- 凭据：本机 Electron safeStorage 解密后仅注入子进程环境变量，未输出、未写入仓库

## `automaticLearningLoop` 结果

```json
{
  "ok": false,
  "status": "error",
  "error": "production learning seed did not produce an independently verifiable positive Root Workflow: {...}"
}
```

因首条生产学习种子运行后即报错，本次结果中**没有生成** `validation`、`positiveReuse`、`negativeTransfer` 字段，循环未继续到后续阶段。

首条运行记录：

```json
{
  "episodeId": "aeb53cc2-4b5c-4130-a209-96e1c7eaa0a1",
  "agentRunId": "3ebc1e6a-acf4-4568-b2e4-f0cfe1586389",
  "workflowId": "2475ae56-7e79-4993-8b22-38a89a739c0f",
  "agentStatus": "done",
  "modelCalls": 4,
  "toolCalls": 9,
  "inputTokens": 13366,
  "outputTokens": 3782,
  "seedVerification": {
    "passed": true,
    "failureType": null,
    "forbiddenReads": [],
    "forbiddenAnswerTermsPresent": [],
    "requiredToolsUsed": ["file.search"],
    "missingRequiredTools": []
  },
  "settlement": {
    "id": "f2aa9590-acf0-4fdc-b381-34e2e171596e",
    "learningReady": false,
    "positiveLearningReady": false,
    "outcome": "unverified"
  }
}
```

断点：AgentRun 状态 `done` 且种子独立验证通过（使用 `file.search`、无禁止读取/禁止答案词），但 Root Workflow Settlement 为 `outcome="unverified"`、`learningReady=false`、`positiveLearningReady=false`，未满足脚本的可独立验证正向 Root Workflow 要求，导致 `automaticLearningLoop` 以 `status="error"` 结束。

## 同轮其他轨道

- 自动提炼：`candidateCreationRate=0.6667`、`methodStrategyExtractionRate=0.5`、`methodStructureCompletenessRate=0.5`、`claimEvidenceBindingRate=1.0`、`methodStepCapabilityAvailabilityRate=1.0`
- 迁移对照：C0 12/12，E4 11/12（`answer_hallucination: 1`），E5 10/12（`negative_transfer_contamination: 1`、`answer_hallucination: 1`）

## 过程文件

- `results.json`：完整结果
- `run-output.log`：完整终端输出
- `launch-safe-storage.cjs`：safeStorage 注入启动脚本（运行期读取，不含密钥）

## 备注

- 测试输出与启动脚本不含 API Key。
- 本次未修改代码、未新建分支。
