# 4153aef 真实 DeepSeek 两轮复测记录（2026-12-15）

## 代码与测试基线

- 分支：`fix/runtime-workflow-integrity`
- 提交：`4153aef`（含 `c622870` 与 `4153aef` 的 Verify workflow ancestry / pre-settlement AgentToolRun 修复）
- 生产路径：`startServer` 真实 HTTP API，未注入 `agentToolProviderFactory`，走 `ModelRouter + ResilientProvider + DeepSeek`
- 模型：`deepseek` / `deepseek-chat`
- 本轮分支单元/回归测试：**96/96 pass**；`npm run arch:lint` 通过
- 说明：Round 1 初次尝试时模型自行在 `apply_edit` 与 `save` 传入不同的可选 `idempotencyKey`，被保存幂等校验合法拒绝；harness 随后在提示中要求只传 schema 必需字段（不传 `idempotencyKey`）后重跑完成。该调整不改变本轮 workflow / learning 检查项。

## 重点检查结果（两轮均通过）

### 1. Verify Episode workflow

Round 1：

- Verify Episode：`3bc0eead-f02b-45ea-a896-2cc66786a5aa`
- Verify AgentRun：`b65f294b-0e81-4d4c-955e-5ee65c93a459`
- `workflow.stage`：`verify`
- `workflow.parentRunId`：`4755a0f0-89e3-41e3-ad90-34d700d7ba68`（非 null）
- `workflow.learningEligible`：`false`

Round 2：

- Verify Episode：`20227128-036c-4201-bc92-717b0aef2cd3`
- Verify AgentRun：`dfa75ae7-865d-42b9-ae1e-c3f866c32abe`
- `workflow.stage`：`verify`
- `workflow.parentRunId`：`61a0aed1-af14-412e-9e65-ab8aca671322`（非 null）
- `workflow.learningEligible`：`false`

Save Episode 同样为 `stage=save`、`parentRunId` 非 null、`learningEligible=false`；Apply Episode 为根任务 `stage=apply`、`parentRunId=null`、`learningEligible=true`。

### 2. 学习 Job 只由符合条件的根任务创建

Round 1：

- `experience.learn` Job 总数：`1`
- Job：`f20438f2-b721-4be2-a5e7-990d445a1a49`
- payload：episodeId=`ae6c6f32-cda4-4b64-93c4-e5f0fe305190`（Apply Stage Episode）、agentRunId=`868c3d57-8bbf-4e2b-a572-13b905a75f31`
- 结果：`candidate_created`

Round 2：

- `experience.learn` Job 总数：`1`
- Job：`901117ea-efd0-4f19-8f6f-938e1bd2b689`
- payload：episodeId=`158e209b-046b-43ec-ad17-909495736cd6`（Apply Stage Episode）、agentRunId=`cdc618dc-eb80-445d-9153-2404a49f19d7`
- 结果：`candidate_created`

Verify / Save 子阶段 Episode 均未创建学习 Job。

### 3. 不再产生只描述 Verify 阶段的额外 Candidate

Round 1：

- Experience 总数：`1`
- Candidate：`a077b059-3737-4f31-95ef-39575453ab66`，status=`candidate`，origin=`ae6c6f32-...`
- `finalExperiencesAreCandidate=true`、`candidateNotRetrieved=true`、`retrievalIds=[]`

Round 2：

- Experience 总数：`1`
- Candidate：`e4e0d7eb-0b1e-462f-a968-d7ce36ee8a0d`，status=`candidate`，origin=`158e209b-...`
- `finalExperiencesAreCandidate=true`、`candidateNotRetrieved=true`、`retrievalIds=[]`

## 其他检查（全部通过）

- 第一轮 7 月报表最终磁盘文件正确：`2900.00 / 3475.00 / 575.00`，来源与口径正确
- 第二轮 8 月报表最终磁盘文件正确：`3260.00 / 3980.00 / 720.00`，来源与口径正确
- 两轮 `file.search` 成功，全部工具调用成功
- 两轮 Apply / Save tool call `run_id` 正确关联
- 两轮 Save Run Work Verification 关联编辑事务，验收后 outcome=`success`、technical=`verified`
- 第二轮注入经验后的工具序列：`file.search → file.read ×3 → document.open → document.propose_edit → document.apply_edit`
- Candidate 仍不可被生产检索召回

## 结论

三项重点检查在 `4153aef` 上两轮均通过：Verify/Save 子阶段 Episode 已正确标记非学习资格，只有 Apply 根任务创建学习 Job，且不再出现仅描述 Verify 阶段的额外 Candidate。此前的运行时链路修复继续有效，真实生产 DeepSeek 两轮交付均正确。

经验内容本身的质量问题（如 apply_edit 审批/落盘表述）不在本次提交修复范围内，本轮未重新评估。证据见同目录 `round1-result.json`、`round2-result.json`。
