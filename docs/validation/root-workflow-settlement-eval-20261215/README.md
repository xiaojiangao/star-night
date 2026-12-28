# Root Workflow Settlement 真实环境测试（2026-12-15）

## 代码基线

- 分支：`feat/root-workflow-settlement`
- 测试运行代码提交：`69b49b3fff0de42e00893af3b629020773646a90`（`69b49b3`）
- 运行前 `git rev-parse HEAD` 与 `STARNIGHT_EXPECT_COMMIT` 强断言一致；tracked 工作树干净
- 生产路径：`startServer` HTTP API，未注入 `agentToolProviderFactory`，走 `ModelRouter + ResilientProvider + DeepSeek`
- Provider / 模型：`deepseek` / `deepseek-chat`
- 分支相关单元测试：`root-workflow-settlement`、Episode、Learning Runner、Learning、Approval Learning、Project Execution Services、Architecture 共 **40/40 pass**
- API Key 经 Electron `safeStorage` 解密后仅注入子进程环境，未输出或落证据

## 场景一：Apply → Verify → Save → 延迟验收 → 结算学习

项目：`round1-project`（7 月费用报表，预期 2900.00 / 3475.00 / 575.00）

### 阶段执行与身份

- Root Workflow ID：`885d45e3-53e8-42ac-aae0-022138ff6511`
- Apply toolRun/AgenRun/Episode：`f7d265b3-...` / `e0733b2a-...` / `7eb2df63-...`
- Verify toolRun/AgenRun/Episode：`762d54a9-...` / `e607bffd-...` / `d607c184-...`
- Save toolRun/AgenRun/Episode：`88ccd714-...` / `b8d79644-...` / `b87ccfaa-...`
- 三个 AgentToolRun、AgentRun、Episode 的 `workflowId` 全部一致
- 最终磁盘文件正确：2900.00 / 3475.00 / 575.00，数据来源与口径正确

### 延迟学习检查

阶段完成后（Apply / Verify / Save 全部结束，且尚未结算）：

- `experience.learn` Job 数：**0**
- Experience 数：**0**
- Settlement 数：**0**
- Root Workflow 状态：`open`

宿主第一次调用 `POST /api/agent-tools/workflow/settle`（outcome=success, requireAcceptance=true, requireSaveReceipt=true, requireTechnicalVerification=true）：

- Settlement v1：`f0f575ca-34ae-46b0-8263-a275934213fe`，trigger=`host_completed`
- `learningReady=false`，`reasons=["acceptance_missing"]`
- 未创建学习 Job

用户验收（`POST /api/agent-tools/run/accept`，accepted）后自动产生 Settlement v2：

- Settlement v2：`921dfecc-9fbb-4ba5-a1bd-2735c27da4ed`，trigger=`user_acceptance`
- `learningReady=true`，`positiveLearningReady=true`，`reasons=[]`
- 重复提交相同结算返回 `duplicate=true`、version=2，不新增 Job
- 学习 Job 总数：**1**
  - Job：`fe650aea-deb1-4f14-b580-a1cda22b26bd`
  - payload：`settlementId=921dfecc-...`、`workflowId=885d45e3-...`、`settlementVersion=2`、`packageHash=3be702da...`
  - 幂等键：`experience.learn:885d45e3-53e8-42ac-aae0-022138ff6511:2:3be702daef68690c16aa7169f42a63e0646da134be508d513e1beba67c16e781`
  - 结果：`candidate_created`

### 学习包与 Candidate

- Settlement Package 包含 3 个 Episode，阶段为 `apply / verify / save`，Snapshot Hash 与数据库一致
- Package 证据视图包含 `save_receipt:`、`task_acceptance:`、`edit_verification:` / `work_verification:` 等跨阶段证据
- Package Hash 与事件记录的 `packageHash` 一致
- 生成的 Candidate：`047e697a-085e-4c1d-b552-da0f829d9246`，status=`candidate`
- `sourceEpisodeIds` 包含 Apply、Verify、Save 三个 Episode
- Claim 证据引用均可追溯到具体 Episode
- 生产检索 `retrievalIds=[]`，Candidate 未被提前召回

### 本轮发现的剩余问题

1. **迟到验收重新结算时丢失上一版结算的 metadata 约束**
   - Settlement v1 `readiness`：`requireSaveReceipt=true`, `requireTechnicalVerification=true`
   - v2 由 `/api/agent-tools/run/accept` 触发，`readiness` 中这两个约束变为 `false`
   - 证据本身仍齐全且结果正确，但若之前声明了 `requiredEvidence` 等策略，迟到验收触发的新版本会丢失这些要求
   - 根因：`handleAgentRunAccept` 调用 `settleWorkflow` 时未传递上一次 Settlement 的 `metadata`/策略字段

2. **工作流级 Candidate 仍存在语义质量问题**
   - 模型把“Write 阶段调用 document.save”与 Apply 阶段提示中“不要调用 document.save”混在一起，产出一条 risk Claim，误把后续 Save 阶段当作违规操作
   - Summary/部分描述仍使用“apply_edit 落库”等不准确措辞（实际 Apply 只写工作副本，Save 才写目标文件）
   - 这是模型提炼质量问题，不属于结算机制缺陷

## 场景二：无 Save 的只读工作流

项目：`round2-readonly-project`

- Workflow Type：`read_only`
- Workflow ID：`137d5c21-ef1b-4612-97da-e1705d1d8d12`
- Run：`9c2d224a-...`，agentRun=`631da457-...`，状态 `done`
- 工具调用：仅 2 次 `file.read`，全部成功；无编辑事务、无保存回执、无写入工具
- Episode：`e0684445-9fcf-4a17-85a3-b58ca4b6b601`，stage=`task`，`learningEligible=true`
- 结算前：Job 0、Experience 0、Settlement 0，Workflow `open`

宿主先提交 `outcome=unverified`：

- Settlement v1 `bbf3c49c-...`：`learningReady=false`，reason=`outcome_unverified`，无 Job

再提交 `outcome=success`：

- Settlement v2 `50e9a481-...`：`learningReady=true`，`positiveLearningReady=true`，无 Save/Acceptance 要求
- 学习 Job：`38afee69-...`，绑定 settlement v2 与 packageHash
- Candidate：`4536905f-40dd-457c-9b25-c5978b93f036`，status=`candidate`，`sourceEpisodeIds` 仅包含该只读 Episode

## 其他静态观察（未纳入本轮真实运行）

- `handleAsk` 已注入 `rootWorkflowService`，但 `handleAskStream` 构造 AgentRuntime 的路径未看到 `rootWorkflowService` 注入；流式 Ask 路径可能仍走旧的单 Episode 学习调度路径，建议后续补测。

## 证据文件

- 场景一完整结果：`workflow-round1-result.json`
- 场景二完整结果：`workflow-readonly-result.json`
- 第一轮与只读结果 JSON 已随本次提交保存；复现 harness 与原始项目数据库保留在 Git 之外
