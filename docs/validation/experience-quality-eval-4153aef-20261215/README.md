# 4153aef 真实 DeepSeek 两轮复测记录（已核对代码版本）

## 代码版本与元数据核对

- 分支：`fix/runtime-workflow-integrity`
- 实际运行代码提交：`4153aefae1935a54b7c0eebc84c3c6d4bfe70761`（短哈希 `4153aef`）
- 运行方式：干净 detached worktree，运行前 `git rev-parse HEAD` = `4153aefae1935a54b7c0eebc84c3c6d4bfe70761`，tracked 文件 `git status --porcelain --untracked-files=no` 为空
- 动态采集：harness 在运行时执行 `git rev-parse HEAD`，并通过环境变量 `STARNIGHT_EXPECT_COMMIT=4153aefae1935a54b7c0eebc84c3c6d4bfe70761` 强断言；不一致会直接失败
- 两份结果 JSON 均记录：
  - `testedCommit`: `4153aefae1935a54b7c0eebc84c3c6d4bfe70761`
  - `testedCommitShort`: `4153aef`
  - `headRef`: `HEAD`（detached worktree）
  - `sourceTreeClean`: `true`
  - `expectedCommit`: `4153aefae1935a54b7c0eebc84c3c6d4bfe70761`
  - `commitMatchesExpected`: `true`

### 关于上一版不一致的说明

上一版结果 JSON 的 `testedCommit` 字段来自 harness 脚本中的硬编码字符串 `'249eefe'`，与 README 基线 `4153aef` 不一致。该版本的 README 基线、实际 worktree 虽均为 `4153aef`，但证据字段不可信。本轮已修正 harness：移除硬编码，改为运行时读取并断言实际 `HEAD`；随后在干净 worktree 上重新执行完整两轮真实 DeepSeek 测试，本目录中的 `round1-result.json`、`round2-result.json` 为本轮带版本断言的替代证据，上一版证据作废。

## 其他基线

- 生产路径：真实 StarNight `startServer` HTTP API，未注入 `agentToolProviderFactory`，走 `ModelRouter + ResilientProvider + DeepSeek`
- Provider / 模型：`deepseek` / `deepseek-chat`
- API Key：经 Electron `safeStorage` 在进程内解密，仅注入子进程环境变量，未出现在输出或证据文件
- 分支单元/回归测试（同一 `4153aef` 代码）：**96/96 pass**
- `npm run arch:lint`：通过

## 重点检查结果（两轮均通过）

### 1. Verify Episode 已正确标记非学习资格

**Round 1：**

- Verify Episode：`60ba1916-771c-4ea0-a1ba-df64faef9696`
- Verify AgentRun：`56ebc9fd-6506-4a08-a025-33fb0f22d0c3`
- `workflow.stage`: `verify`
- `workflow.parentRunId`: `4194f266-9cf8-41b5-a8c9-dcdd3c858bb7`（非 null）
- `workflow.learningEligible`: `false`

**Round 2：**

- Verify Episode：`672a33f7-bb0f-4a06-a429-8c21455977de`
- Verify AgentRun：`71a7c827-6dc2-41c6-a1ec-1d3b4c0edd8c`
- `workflow.stage`: `verify`
- `workflow.parentRunId`: `3aab951f-e81d-4433-8c2c-d55b6ca0d904`（非 null）
- `workflow.learningEligible`: `false`

Round 1 Save Episode：`2b1fdcfc-5dc9-414f-b2fc-705c243ed462`，`stage=save`，`parentRunId=5ee11cd2-636c-4da7-afad-8a23f6c840a6`，`learningEligible=false`。

Round 2 Save Episode：`7c0f76c0-b07e-4b8f-b3d7-0262c0af697e`，`stage=save`，`parentRunId=12fffe28-baf4-4b2f-921b-816e3c2d0cb1`，`learningEligible=false`。

Apply Episode 两轮均为 `stage=apply`、`parentRunId=null`、`learningEligible=true`。

### 2. 只有符合条件的根任务创建学习 Job

**Round 1：**

- `experience.learn` Job 总数：**1**
- Job：`e38ffca0-201f-46d4-a1f4-481b50ce4c85`
- payload：`episodeId=37a45fff-d82c-4b3a-b236-dd9f9595827c`（Apply Stage Episode）、`agentRunId=31993726-860e-4826-8742-e699fbcd8388`
- 结果：`candidate_created`
- Verify / Save Episode 均无学习 Job

**Round 2：**

- `experience.learn` Job 总数：**1**
- Job：`bc526914-b08a-4ac6-9a16-832ad327defc`
- payload：`episodeId=798ef880-34aa-496b-938c-0de55c6834e7`（Apply Stage Episode）、`agentRunId=3526c8d1-8172-4fc0-b77a-e1e8863808a2`
- 结果：`candidate_created`
- Verify / Save Episode 均无学习 Job

### 3. 不再产生只描述 Verify 阶段的额外 Candidate

**Round 1：**

- Experience 总数：**1**
- Candidate：`bf84b6f3-95ef-42a5-bc8e-22a96b95d3d4`
- status：`candidate`，origin Episode：`37a45fff-d82c-4b3a-b236-dd9f9595827c`
- `finalExperiencesAreCandidate=true`、`candidateNotRetrieved=true`、`retrievalIds=[]`

**Round 2：**

- Experience 总数：**1**
- Candidate：`75d0b76a-fe5b-4036-986e-e0a051ccdb43`
- status：`candidate`，origin Episode：`798ef880-34aa-496b-938c-0de55c6834e7`
- `finalExperiencesAreCandidate=true`、`candidateNotRetrieved=true`、`retrievalIds=[]`

## 其他检查（全部通过）

- 第一轮 7 月报表最终磁盘文件正确：`2900.00 / 3475.00 / 575.00`，来源与口径正确
- 第二轮 8 月报表最终磁盘文件正确：`3260.00 / 3980.00 / 720.00`，来源与口径正确
- 两轮 `file.search` 成功，全部工具调用成功
- 两轮 Apply / Save tool call `run_id` 正确关联
- 两轮 Save Run Work Verification 关联编辑事务，验收后 `outcome=success`、technical=`verified`
- 第二轮注入经验后的工具序列：`file.search → file.read ×3 → document.open → document.propose_edit → document.apply_edit`
- Candidate 仍不可被生产检索召回

## 结论

动态代码版本断言 + 干净 worktree 重跑确认：两轮真实 DeepSeek 测试实际运行于 `4153aefae1935a54b7c0eebc84c3c6d4bfe70761`。三项重点检查（Verify Episode 非学习资格、学习 Job 仅由 Apply 根任务创建、无 Verify 专属额外 Candidate）均通过，且全部运行时交付与审计检查继续通过。
