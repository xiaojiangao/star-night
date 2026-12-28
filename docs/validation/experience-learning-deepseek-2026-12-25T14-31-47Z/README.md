# DeepSeek 学习闭环反馈整合验收（2026-12-25 本地运行，UTC 2026-12-25T14:31Z）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 代码基线：`06ec56cd0f5806b1b38f3d72b055d79899d77b44`
- 启动方式：PowerShell 下 `npm.cmd run experience:learning:deepseek:safe-storage`
- 测试文件：`tests/experience-deepseek.integration.test.mjs`（完整运行两个测试用例，无 test-name 过滤）
- 模型：`deepseek-flash`
- 凭据：本机 Electron safeStorage 解密后仅注入子进程环境变量，未输出、未写入仓库
- 耗时：155809.0573ms（用例 1：76873.6815ms；用例 2：78700.3519ms）
- 退出码：`1`（测试子进程 exited 1；`npm.cmd` `$LASTEXITCODE=1`）
- 完整输出：见同目录 `run-output.log`
- `DEEPSEEK_EXPERIENCE_TRACE`：**未输出**。用例 2 在 `tests/experience-deepseek.integration.test.mjs:536` 断言失败，位于用例末尾 `console.log('DEEPSEEK_EXPERIENCE_TRACE ...')` 之前，因此本次运行没有 trace 行。

## 总体结果

失败（1 pass / 1 fail）。

- 用例 1 `live DeepSeek does not create an ungrounded Candidate from a routine single-read Episode`：**通过**（76873.6815ms）。
- 用例 2 `live DeepSeek learns from one settled workflow and promotes only after independent workflow reproduction`：**失败**（78700.3519ms），失败点为新增的运行时使用反馈对账断言：

```
AssertionError [ERR_ASSERTION]: the real DeepSeek comparison prompt must contain the Experience usage feedback
    at TestContext.<anonymous> (tests/experience-deepseek.integration.test.mjs:536:14)
actual: undefined
```

失败之前的断言均已通过：

- 自动学习 Candidate 并经独立工作流复现晋升 `verified`（第 1 轮 2 个工作流仍为 candidate，第 2 轮 3 个工作流转 verified）
- 刚学习出的真实 Experience 完成 `model_reviewed_adaptation`、任务专属检查与执行验证
- 完全匹配任务直接复用（`experience_plan`，`toolCalls` > 0，`modelCalls === 0`）
- 直接复用结算后自动调度了反馈学习任务（`feedbackJobs.length === 1` 断言通过）
- 失败发生于检查反馈学习模型比较 prompt 是否携带该 Experience 的使用反馈时；`feedbackPrompts` 中未找到包含 `currentEpisode.experienceUsages`（`experienceId === verified.id`）的 JSON 载荷。

## 最小断点定位（代码静态核对，未修改代码）

`src/core/agent-runtime.js:883` 在记录经验使用阶段时传入：

```js
version: item.version ?? null,
```

WorkPlan 复用路径中的 `item` 来自 `experienceService.store.get(experienceId)`（`experience-store.js:259`），其 `version` 字段是对象 `{ id, number, status, content, ... }`，不是数字版本号。`ExperienceStore.recordUsage` 会以该值调用 `_currentVersion(experienceId, versionNumber)` 执行 `WHERE version = ?`，`node:sqlite` 对位置参数绑定对象会报错（实测 `Unknown named parameter 'id'`）；该异常被 `AgentRuntime._recordExperienceStage` 的 `try/catch` 静默吞掉。结果是没有任何 `experience_usages` 行写入，Episode 快照的 `experienceUsages` 为空；后续反馈学习模型调用拿不到使用反馈（比较路径的 `currentEpisode.experienceUsages` 为空，若走新提炼路径则不含 `currentEpisode` 结构），最终触发 line 536 断言。

同一 `_recordExperienceStage` 也用于常规检索/呈现/结果记录，且 `searchExperiences` 返回的项同样经 `store.get` 水合（`version` 为对象）；现有单测中的 `experienceService` 是只把事件 push 到数组的 fake，因此未覆盖真实 `ExperienceStore.recordUsage` 的版本校验。

## 明确不包含

- 未修改仓库代码，未重跑真实模型测试
- 本次未获得 `DEEPSEEK_EXPERIENCE_TRACE`、校验 trace 或最终 Runtime 结果（失败点在输出 trace 之前）
- 未运行 Learning 以外的 Transfer/Adaptation/WorkPlan 专项或完整测试集
