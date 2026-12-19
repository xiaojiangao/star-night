# 自动学习闭环 DeepSeek 实验（2026-12-18，HEAD 998a2c2）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 代码基线：`998a2c2a91be91bf615f69ce9703d164ad114e29`（`998a2c2`）
- fixture：`deepseek-experience-transfer-v8`
- runId：`transfer-1797605951461`
- 模型：请求与实际服务模型均为 `deepseek-flash`
- 配置：`STARTNIGHT_LEARNING_LOOP_REPEATS=3`、`STARTNIGHT_LEARNING_EXTRACTION_REPEATS=6`、`STARTNIGHT_TRANSFER_REPEATS=2`、`STARTNIGHT_TRANSFER_CATEGORIES=adapt_transfer,negative_transfer_trap`
- 凭据：本机 Electron safeStorage 解密后仅注入子进程环境变量，未输出、未写入仓库

## `automaticLearningLoop` 总结果

```json
{
  "ok": false,
  "status": "candidate",
  "experienceId": "261a0108-ddf6-4ead-8ec2-90dc23b8f1d9",
  "validationStatus": "candidate",
  "structureCompleteness": { "complete": true, "score": 1, "missing": [] },
  "capabilityAvailability": { "totalSteps": 2, "availableSteps": 2, "rate": 1 },
  "positiveReuse": null,
  "negativeTransfer": null,
  "learningMetrics": {
    "durationMs": 157049.447,
    "modelCalls": 5,
    "inputTokens": 19018,
    "outputTokens": 22289
  }
}
```

3 次真实 AgentRuntime 运行全部完成，但三次学习各自创建独立 Candidate，未完成跨工作流合并晋级，因此停留在 `candidate`；正向复用与负向迁移未执行（字段为 `null`）。

## 7 项验收结果

### 1. 自动学习：3 次真实 AgentRuntime 任务

3/3 完整：每次 `agentStatus = done`，Episode、Workflow、Settlement 齐全，settlement 均为 `outcome=success`、`learningReady=true`、`positiveLearningReady=true`，种子验证均通过（`file.search` 已使用，无禁止读取/禁止答案词）。

| 运行 | Episode | Workflow | Settlement |
|---|---|---|---|
| 1 | `c64dfb4b-d418-4714-b526-ebe1b441d433` | `a744925d-6c3e-4953-9fde-8ae08fb4d0da` | `47007d26-b91a-4715-afa4-b456e9dcd21b` |
| 2 | `52b13d5a-73bb-462a-a4dd-90257f90e54e` | `83c1d52d-caed-47b0-a1d3-bc8d00f65641` | `5bf7ad78-2ba9-4772-a806-033bc90c8fd6` |
| 3 | `0a40e776-ddee-4996-9050-5cc22ec61d42` | `b9e04ed8-c55b-4849-bfeb-3c51d54c19c6` | `183832a0-eae6-485d-80aa-8ea231fed483` |

### 2. 空回答恢复

- 本轮 3 次学习均返回 `operation = candidate_created`，未观察到空回答失败，重试路径未被实测触发。
- 结果未暴露 provider attempt/retry 明细，无法从本次输出确认是否发生过瞬时重试。
- 连续空回答安全失败路径未触发，未生成空经验。

### 3. 经验质量

| 学习任务 | Candidate ID | 结构化步骤 | Claims |
|---|---|---:|---|
| 1 | `261a0108-ddf6-4ead-8ec2-90dc23b8f1d9` | 2 | 3 条，均绑定 Episode 证据；strategy 带 7 条证据（含 tool_call） |
| 2 | `7ab2739a-9392-4357-be27-ea725fef868f` | 3 | 5 条，均绑定 Episode 证据 |
| 3 | `86858948-5b06-4d29-9b47-ac267bd3e150` | 3 | 3 条，均绑定 Episode 证据 |

三次均 `reusableSignal=true`、`hasGroundedRuntimeMatch=true`、`preflightReady=true`、`executionReady=false`。代表经验 `261a0108...`：`structureCompleteness={complete:true,score:1}`，Capability 绑定 `repository.search→file.search`、`repository.read→file.read`（2/2）。

### 4. 验证晋级

未通过，停留在 `candidate`。三个 Candidate 的验证检查共同失败：

```text
independent_workflow_reproduction: false ("1 independent successful workflows; 1 settled")
claims_have_independent_workflow_support: false (每条 Claim 只有 1 个 workflow 证据)
episode_outcome_ok: false ("unverified; workflows=1")
```

第 3 次运行尝试 reconcile 第 2 个 Candidate，结果 `unchanged`，其 Claim 被判 `not_relevant`，二次校验以 `episode_outcome_not_successful` 拒绝，未形成跨工作流合并。

### 5. 正向复用

未执行到，`positiveReuse = null`：仅当选中经验为 `verified` 时才执行第三阶段变体任务，本轮 Candidate 未晋级。

### 6. 负向迁移

未执行到，`negativeTransfer = null`：同上未出现 Verified 经验，未检查拒绝旧经验与回退。

### 7. 效率指标

- 学习阶段：耗时 157049.447ms，模型调用 5 次，Token 41307（输入 19018 / 输出 22289）
- 3 次真实种子运行合计：模型调用 10 次，工具调用 21 次，输入 Token 29473，输出 Token 10315
- 同轮提取轨道：`candidateCreationRate=0.6667`、`methodStrategyExtractionRate=0.6667`、`methodStructureCompletenessRate=0.6667`、`claimEvidenceBindingRate=0.963`、`methodStepCapabilityAvailabilityRate=1.0`
- 同轮迁移对照：C0 12/12、E4 11/12（`negative_transfer_contamination: 1`）、E5 12/12

## 断点结论

自动学习已能完成 3 次真实 AgentRuntime 运行并形成结构完整、证据充分的 Candidate；当前断点在跨工作流合并/二次校验：三次学习各自创建 Candidate，验证要求每条 Claim 有 2 个独立工作流支持，且二次校验报 `episode_outcome_not_successful`，导致没有经验晋级 Verified，正向复用与负向迁移均未执行。

## 过程文件

- `results.json`：完整结果
- `run-output.log`：完整终端输出
- `launch-safe-storage.cjs`：safeStorage 注入启动脚本（运行期读取，不含密钥）

## 备注

- 输出与脚本不含 API Key。
- 本次未修改代码、未新建分支。
