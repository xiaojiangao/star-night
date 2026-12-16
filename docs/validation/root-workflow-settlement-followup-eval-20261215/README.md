# Root Workflow Settlement Follow-ups 真实环境测试（2026-12-15）

## 代码基线

- 分支：`fix/root-workflow-settlement-followups`
- 测试运行代码提交：`422f7027fc01c4633e3fb278a2de4f2b2b7d3898`（`422f702`）
- 运行前动态 `git rev-parse HEAD` 与 `STARNIGHT_EXPECT_COMMIT` 强断言一致；tracked 工作树干净
- 生产路径：`startServer` HTTP API，未注入测试 Provider 工厂，走 `ModelRouter + ResilientProvider + DeepSeek`
- Provider / 模型：`deepseek` / `deepseek-chat`
- 分支相关单元测试（`root-workflow-settlement`、Episode、Learning Runner、Learning、Approval Learning、Project Execution Services、Architecture）：**41/41 pass**
- API Key 仅经 Electron `safeStorage` 注入子进程环境变量，未输出或写入证据

## 场景一：Apply → Verify → Save → 迟到验收 → 结算学习

项目：`round1-project`，7 月费用报表，预期 `2900.00 / 3475.00 / 575.00`

### 阶段与延迟学习

- Root Workflow ID：`597c6e87-8fbd-4068-8bd7-cb87e65d14ae`
- Apply Episode：`fc9046a6-aaf6-4e1c-89f0-6e639b606074`
- Verify Episode：`baf0d4bd-be12-4fb9-832d-9651f11cd58f`
- Save Episode：`afde6eb8-7866-4e0c-b419-edfae50e9aa5`
- 三个 stage Run、AgentRun、Episode 均共享同一 `workflowId`
- Apply / Verify / Save 完成但未结算前：`experience.learn` Job 数 = 0、Experience = 0、Settlement = 0，Workflow 状态 `open`
- 最终磁盘文件正确：`2900.00 / 3475.00 / 575.00`，数据来源与口径正确

### 结算策略保留与迟到验收（上轮缺陷复测）

第一次结算（outcome=success, requireAcceptance=true, requireSaveReceipt=true, requireTechnicalVerification=true）：

- Settlement v1 `e592eacd-...`：`learningReady=false`，reason=`acceptance_missing`，无 Job

迟到验收后自动重新结算：

- Settlement v2 `eb10e16b-...`：trigger=`user_acceptance`，`learningReady=true`，`positiveLearningReady=true`
- **策略保留验证通过**：
  - v2 `readiness.requireSaveReceipt = true`
  - v2 `readiness.requireTechnicalVerification = true`
  - v2 `package.metadata` 保留 `requireSaveReceipt/requireTechnicalVerification`
- 重复提交相同结算：`duplicate=true`、version=2，未重复创建 Job
- 学习 Job 总数：**1**
  - Job：`0537e068-06b9-48f2-b8d6-18f173c7ed97`
  - payload 绑定 `settlementId=eb10e16b-...`、`workflowId=597c6e87-...`、`settlementVersion=2`、`packageHash=34eafd2a...`
  - 幂等键：`experience.learn:597c6e87-8fbd-4068-8bd7-cb87e65d14ae:2:34eafd2a8a3b5a8d2be9730f193f0c54ac4a718444cc104c0f243c5b19e1e5a6`

### 阶段归因与 Candidate

- Candidate：`6acd6212-24f8-4ef2-ae43-a6bbe5a3d12a`，status=`candidate`
- `sourceEpisodeIds` 包含 Apply / Verify / Save 三个 Episode
- 生成 Claim 数：9，`rejectedClaims=[]`
- **所有 Claim 均有显式 stage**：apply / verify / save / workflow
- **每条 Claim 的证据 Episode 阶段与声明 stage 一致**（workflow claim 证据跨 ≥2 阶段）
- **不再出现把 Save 阶段正常调用 document.save 误判为 Apply 违规的 Claim**
- 生产检索 `retrievalIds=[]`，Candidate 未被提前召回

### 观察

- 本模型的提取结果中 `problem` / `causal` 字段仍为 null，策略与 Claim 质量提升但根因字段存在模型输出波动；不属于本次结算 followup 的修复范围。

## 场景二：无 Save 的只读工作流

- Workflow Type：`read_only`
- Workflow ID：`92d92cb4-07f8-4f42-91e8-47f1961c8de3`
- Run：`0cc700a1-...`，AgentRun：`bd5c13e1-...`，状态 `done`
- 仅调用 2 次 `file.read`，全部成功；无写入工具、无编辑事务、无保存回执
- Episode：`4cf0112e-eb30-4c9f-aae7-d1b75816a00b`，stage=`task`，learningEligible=true
- 结算前 Job 0、Experience 0、Settlement 0，Workflow `open`
- 先提交 `outcome=unverified`：Settlement v1 `b8ede075-...`，`learningReady=false`（`outcome_unverified`），无 Job
- 再提交 `outcome=success`：Settlement v2 `7eb9991b-...`，`learningReady=true`、`positiveLearningReady=true`，不要求 Save/Acceptance
- 学习 Job 1 个：`60b711da-...`，绑定 v2 的 settlementId / workflowId / packageHash
- Candidate：`85ba7345-f055-4e25-8ef1-3be75cf2fce0`，status=`candidate`，sourceEpisodeIds 仅 1 个只读 Episode
- 生成 Claim 4 条，全部显式标注 stage=`task`

## 结论

`fix/root-workflow-settlement-followups` 的改动在真实 DeepSeek 环境下验证通过：

1. 延迟学习与 Root Workflow 结算机制正常工作；
2. 迟到验收重新结算保留上一版策略 metadata；
3. 工作流学习包跨阶段归因到具体 Episode；
4. Claim 必须带显式 stage 且与证据阶段一致；
5. 原先“把 Save 阶段误判为 Apply 违规”的 Claim 不再出现；
6. 无 Save 的只读工作流也能独立结算并按策略触发学习；
7. 生产 ModelRouter/ResilientProvider 路径、文件交付、保存与验收均正常。

## 证据文件

- 场景一：`workflow-round1-result.json`
- 场景二：`workflow-readonly-result.json`
- 复现 harness 与原始项目数据库保留在 Git 之外
