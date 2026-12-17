# PR #33 第六次真实 DeepSeek 集成测试记录（2026-12-17）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 运行时代码基线：`e41c83e`（含 episode-local 事实分离与 Claim durability 修正）
- 模型：`deepseek-flash`
- 凭据：本机 Electron safeStorage 解密后仅注入子进程环境变量，未输出、未写入仓库
- 启动方式：`npx electron docs/validation/experience-deepseek-integration-2026-12-17T13-56-45Z/launch-safe-storage.cjs`

## 运行结果

- tests：2
- pass：1
- fail：1
- exit code：1
- duration：46918.83ms

| 测试 | 结果 | 耗时 |
|---|---|---:|
| `live DeepSeek completes Episode → candidate Experience persistence` | PASS | 4112.87ms |
| `live DeepSeek learns from one settled workflow and promotes only after independent workflow reproduction` | FAIL | 42589.89ms |

## 三个环节结果

### 1. 第一次真实 DeepSeek 提炼
通过：Candidate 创建成功，Claim durability / 证据支持断言通过。

### 2. 第二次独立工作流
通过：`experience_reconciled`，所有 Claim 获得独立工作流证据支持，Experience 晋级 Verified。

- Experience ID：`d48a54e9-e215-4b7c-aad8-5deb53472aa1`
- Experience version：3

### 3. 第三个独立任务的生产消费

- 规划：`mode = "experience_plan"`，`candidateCount = 1`，`candidateExperienceIds = ["d48a54e9-e215-4b7c-aad8-5deb53472aa1"]`
- 决策：`selected`，`score = 0.82`，`risk = 0.15`
- 适用性：`decision = "adaptable"`，`differences = ["task_wording_rephrased_with_grounded_problem_anchor"]`
- WorkPlan 成功编译，2 步：
  - `step-1`：`file.search`，Capability `tool:file.search`
  - `step-2`：`file.read`，依赖 `step-1`，Capability `tool:file.read`
- ToolRuntime：`step-1` 执行 `file.search` 状态 `verified`，证据 `tool_call:8c0b76f0-e6a3-4313-b2b4-878ea9c41d6d`；但返回 `hits: []`、`total: 0`
- 失败：`step-2` 未执行，`precondition_evaluator_unavailable`；计划状态 `blocked`

```json
{
  "execution": {
    "status": "blocked",
    "reason": "precondition_evaluator_unavailable",
    "steps": [
      {"stepId": "step-1", "status": "verified", "tool": "file.search"},
      {"stepId": "step-2", "status": "blocked", "reason": "precondition_evaluator_unavailable"}
    ]
  }
}
```

失败位置：`tests/experience-deepseek.integration.test.mjs:299`，`actual: 'blocked'`，`expected: 'succeeded'`。

- 最终 `verification === 'verified'` 未通过（整单 blocked）。
- 消费阶段 `modelCalls === 0` 因第 299 行断言中止，未执行到、未验证。

## 实验边界

- 前两个学习工作流仍是测试 fixture 构造的 Episode/工具观察，不是完整 AgentRuntime 真实执行。
- 第三阶段消费走生产 Runtime。
- 本次未修改代码、未新建分支；测试输出中不含 API Key。

## 过程文件

- `live-test-output.log`：完整终端输出与失败栈
- `launch-safe-storage.cjs`：safeStorage 注入启动脚本（运行期读取，不含密钥）
