# 新代码真实 DeepSeek 评测记录（2026-12-15）

## 代码基线

- 分支：`fix/runtime-workflow-integrity`
- 提交：`249eefe`（包含 `1402c4a` 工作流/审计修复及后续回归测试）
- 测试入口：真实 StarNight `startServer` HTTP API，**不再注入 `agentToolProviderFactory`**，走生产 `ModelRouter` + `ResilientProvider` + 真实 DeepSeek 客户端
- Provider / 模型：`deepseek` / `deepseek-chat`
- API Key：经 Electron `safeStorage` 在进程内解密，仅注入子进程环境变量，未出现在输出或证据中

## 本轮相较上轮扩大覆盖的检查项

1. 生产 Provider 路径（ModelRouter → ResilientProvider → DeepSeek tool turn）
2. 真实 `file.search` 搜索工具可用性
3. 真实 `document.open / propose_edit / apply_edit / verify_edit / save` 全链路
4. Apply 审批、Verify、Save 审批与用户验收
5. `document.save` 工具调用 `run_id/trace_id` 审计关联
6. Save Run 的 Work Verification 事务关联与验收后 outcome
7. Episode workflow 阶段与 learningEligible 分类（Apply / Verify / Save）
8. 子阶段 Episode 是否跳过经验学习 Job
9. Candidate 不可被生产检索提前召回的边界
10. 第二轮独立注入首轮经验后的跨任务迁移（数值与超限类别不同）

## 本地单元/回归测试

命令（新分支 worktree）：

```text
node --no-warnings --test --test-concurrency=1 \
  tests/experience-migrations.test.mjs \
  tests/experience-store.test.mjs \
  tests/experience-episode.test.mjs \
  tests/experience-learning.test.mjs \
  tests/experience-model-adapter.test.mjs \
  tests/experience-learning-runner.test.mjs \
  tests/experience-service.test.mjs \
  tests/experience-slice.test.mjs \
  tests/tool-loop.test.mjs \
  tests/provider-limiter-tool-turn.test.mjs \
  tests/document-tool-catalog.test.mjs \
  tests/project-execution-services.test.mjs \
  tests/architecture.test.mjs \
  tests/agent-tool-approval-learning.test.mjs \
  tests/agent-run-approval.test.mjs
```

结果：**94/94 pass**；`npm run arch:lint` 通过。

## 第一轮真实任务结果

- 任务：依据 `data/expenses.csv` 与 `data/reimbursement-policy.md` 重算并修正 `docs/monthly-expense-report.md`（7 月费用月报）
- 预期：可报销 2900.00，全部票据 3475.00，剔除 575.00，末行数据来源与口径
- 最终磁盘文件：**全部匹配预期**
- `file.search` 真实调用成功，所有工具调用无失败
- 生产 `ModelRouter` 路径工具循环正常（`ResilientProvider` 修复生效）
- `document.save` 的 `tool_calls.run_id` 正确绑定 Save Agent Run
- Save Run 的 Work Verification 找到编辑事务；保存成功并用户验收后 outcome=`success`、technical=`verified`
- 自动生成 3 个 Episode：
  - apply：`cf1ae8d4-362f-4a94-98c7-9711f26a5a35`，workflow `{stage:'apply', parentRunId:null, learningEligible:true}`
  - verify：`47727bbf-3f19-47c9-926e-d14ebadd52c8`，workflow `{stage:'verify', parentRunId:null, learningEligible:true}` ← **缺陷**
  - save：`47c2d66a-a5e5-4134-aa1a-5c20161aeddb`，workflow `{stage:'save', parentRunId:'629bd20f-...', learningEligible:false}`

### 第一轮 DeepSeek 提炼结果

根任务 Candidate `42c3b5e6-be2d-4034-969d-2895f6cc13d0`：

- 问题：有（description / goal / constraints）
- 原因：有（description / mechanism / evidenceBasis）
- 策略：有（6 步，包含 `file.search` 定位口径、读取三份文件、逐笔按上限重算、open、propose、apply）
- 适用条件：有
- 排除条件：有
- 7 条 Claim，`rejectedClaims=[]`
- 仍有准确性问题：
  - 策略第 6 步写为“等待审批后 document.apply_edit”，但系统协议是调用 `document.apply_edit` 才创建审批 Wait 并由宿主审批
  - Summary/Claim 称 `apply_edit` 后“修改已落盘到目标文档”，实际 Apply 只写工作副本；磁盘文件只有 `document.save` 后才变化
- 最终经验状态：`candidate`（不被生产检索召回）

### 未通过的检查项（新缺陷）

`childEpisodesNotLearningEligible=false`、`learningJobsOnlyRoot=false`：

- Verify Episode 在 AgentRuntime 内部生成时，`AgentToolService._runBackground` 还没有把 `agent_run_id` 写回 `agent_tool_runs`；EpisodeRecorder 通过 `agent_run_id` 查不到 `origin_run_id`，因此把 verify 阶段误标为根任务（`parentRunId=null, learningEligible=true`）
- Apply Episode 与 Verify Episode 各创建一个学习 Job，最终产生 2 个 Candidate：根任务 Candidate `42c3b5e6-...` 与仅“验证编辑事务”的 Candidate `b0dd92f3-...`
- Save Run 因等待审批时 `agent_tool_runs.agent_run_id` 已关联，分类正确（`learningEligible=false`，无学习 Job）
- DB 中 verify 的 `agent_tool_runs` 行实际带有 `origin_run_id=1d6856be-...`（apply tool run id），但 Episode workflow 仍为 null，证明是时序问题

## 第二轮独立经验评测

- 任务：2026 年 8 月费用月报，结构与规则相似但数值/超限项不同
- 预期：可报销 3260.00，全部票据 3980.00，剔除 720.00，末行数据来源与口径
- 评测方式：使用第一轮根任务 Candidate Version 1 文本做独立注入（未改生产检索、未升级 Candidate）；补充说明真实审批协议（调用 apply_edit/document.save 才创建 Wait）
- Agent 首轮工具序列：`file.search → file.read ×3 → document.open → document.propose_edit → document.apply_edit`，与注入经验步骤一致
- 最终磁盘文件：**全部匹配第二轮预期**（未照抄第一轮数值）
- Save 审计、Work Verification、验收 outcome 均正确通过
- 同样复现 Verify Episode 时序缺陷：verify Episode `87eda351-...` 的 workflow `{stage:'verify', parentRunId:null, learningEligible:true}`，额外生成第二个 Candidate `895f8276-...`
- 最终经验均为 `candidate`，`retrievalIds=[]`，未进入生产检索

## 结论

新分支已修复上轮 3 个主要运行时问题（Provider tool turn 转发、document.save 审计上下文、搜索依赖注入），真实生产路径与两轮文件交付均正确，Save 验收 outcome 恢复为 `success`。

但 `fix/runtime-workflow-integrity` 的 **非审批型子阶段 Run workflow 分类仍有真实时序缺陷**：Verify Run 的 Episode 被误判为根任务并产生额外学习 Job/Candidate。需要修复 Episode 记录与 `agent_tool_runs.agent_run_id` 关联顺序（或显式传入 workflow/toolRun 信息）后再重新验证。

## 证据文件

- 第一轮结果：`round1-result.json`
- 第二轮结果：`round2-result.json`
- 复现 harness：本目录之外的本机临时目录保留（未提交）
