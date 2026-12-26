# PR #33 第二次真实 DeepSeek 集成测试记录（2026-12-17）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 运行时代码基线：`5479b58`（PR #33 最新 head）
- 模型：`deepseek-flash`
- 凭据：本机 Electron safeStorage 解密后仅注入子进程环境变量，未输出、未写入仓库
- 启动脚本：`docs/validation/experience-deepseek-integration-2026-12-17T13-56-45Z/launch-safe-storage.cjs`
  - 该脚本是 Electron 主进程脚本，需由本地 Electron 二进制执行；纯 `node` 下 `require('electron')` 只返回路径字符串，无法调用 `safeStorage`
- 测试命令：`node --no-warnings --test tests/experience-deepseek.integration.test.mjs`

## 运行结果

- tests：2
- pass：1
- fail：1
- exit code：1
- duration：27155.75ms

| 测试 | 结果 | 耗时 |
|---|---|---:|
| `live DeepSeek completes Episode → candidate Experience persistence` | PASS | 2552.66ms |
| `live DeepSeek learns from one settled workflow and promotes only after independent workflow reproduction` | FAIL | 24411.46ms |

## 失败详情

失败位置：`tests/experience-deepseek.integration.test.mjs:299`

```text
AssertionError [ERR_ASSERTION]: {}
+ actual - expected

+ undefined
- 'succeeded'

at TestContext.<anonymous> (tests/experience-deepseek.integration.test.mjs:299:14)
```

失败的断言：

```js
assert.equal(reused.workPlanExecution?.status, 'succeeded',
  JSON.stringify({ planning: reused.workPlan, execution: reused.workPlanExecution }));
```

诊断信息为 `{}`，说明 `reused.workPlan` 与 `reused.workPlanExecution` 均为 `undefined`，即第三阶段 `AgentRuntime` 未触发/未生成可执行的 WorkPlan。

## 失败前已通过的检查

第二个测试在到达第 299 行前已通过：
- 第一次提炼 `candidate_created`；
- `qualityAssessment.reusableSignal === true`；
- 第二次独立工作流返回 `experience_reconciled`，验证状态为 `verified`；
- 两个工作流的 Episode 都进入 `sourceEpisodeIds`，所有 Claim 的 evidence 覆盖至少两个 workflow；
- 第三任务构造前对自动经验静态检查通过：存在 `runtimeMatch` 匹配短语、至少 2 个结构化策略步骤、每个步骤均可动态绑定可用 Capability、`preflightReady === true` 且 `executionReady === false`。

## 未执行到的检查

因第 299 行断言失败，后续未执行到、未验证：
- 第三任务 `agentStatus === 'done'`；
- `verification?.status === 'verified'`；
- 第三阶段 `used.modelCalls === 0`；
- `used.toolCalls > 0`；
- `experienceIdsUsed === [verified.id]`；
- 每步骤 `status === 'verified'` 且带 `tool_call:` 证据。

## 边界说明

- 前两个学习工作流的 Run/Episode 及工具观察仍由测试 fixture 构造；DeepSeek 提炼、跨工作流合并与晋级是真实调用。
- 第三阶段设计为走真实生产 `AgentRuntime`，但本次未到达执行阶段，因此不能视为完整真实 AgentRun 学习闭环。
- 本次未修改生产代码或测试代码。
- 测试输出中不含 API Key。

## 过程文件

- `live-test-output.log`：本次完整测试输出与失败栈
- `launch-safe-storage.cjs`：safeStorage 注入启动脚本（运行期读取，不含密钥）
