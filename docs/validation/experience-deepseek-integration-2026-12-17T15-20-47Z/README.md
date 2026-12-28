# PR #33 第四次真实 DeepSeek 集成测试记录（2026-12-17）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 运行时代码基线：`1a99ef0`（PR #33 最新 head）
- 模型：`deepseek-flash`
- 凭据：本机 Electron safeStorage 解密后仅注入子进程环境变量，未输出、未写入仓库
- 启动方式：`npx electron docs/validation/experience-deepseek-integration-2026-12-17T13-56-45Z/launch-safe-storage.cjs`
- 测试命令：`node --no-warnings --test tests/experience-deepseek.integration.test.mjs`

## 运行结果

- tests：2
- pass：1
- fail：1
- exit code：1
- duration：25472.95ms

| 测试 | 结果 | 耗时 |
|---|---|---:|
| `live DeepSeek completes Episode → candidate Experience persistence` | PASS | 7001.04ms |
| `live DeepSeek learns from one settled workflow and promotes only after independent workflow reproduction` | FAIL | 18266.32ms |

## 第三阶段规划诊断

失败位置：`tests/experience-deepseek.integration.test.mjs:299`

```json
{
  "planning": {
    "mode": "full_exploration",
    "reason": "no_candidate_selected",
    "candidateCount": 1,
    "candidateExperienceIds": ["9c533259-e6a8-4add-8bda-415fab8496c8"],
    "decisions": [
      {
        "experienceId": "9c533259-e6a8-4add-8bda-415fab8496c8",
        "decision": "rejected",
        "reason": "WORK_PLAN_NOT_APPLICABLE"
      }
    ],
    "rejectedExperienceIds": ["9c533259-e6a8-4add-8bda-415fab8496c8"]
  },
  "plan": null,
  "execution": null
}
```

## 关键验收点

| 验收点 | 结果 |
|---|---|
| 1. 自动经验仍晋级 Verified | 通过（失败发生在第三阶段第 299 行） |
| 2. 第三阶段检索到该经验 | 通过：`candidateCount = 1`，候选经验 `9c533259-e6a8-4add-8bda-415fab8496c8` |
| 3. 不同措辞任务判为 adaptable | 评估器已给出 adaptable；规划诊断不再为 `no_explicit_runtime_match_rule`，而是编译阶段 `WORK_PLAN_NOT_APPLICABLE` |
| 4. WorkPlan 编译与 Capability 绑定 | 未通过：`plan = null` |
| 5. ToolRuntime 执行与证据验证 | 未执行到、未验证：`execution = null` |
| 6. 消费阶段 `modelCalls === 0` | 未执行到、未验证（第 299 行断言失败，后续断言未运行） |

## 断点定位

- `src/core/project-experience-work-plan.js` 的新增中文问题锚点路径返回 `decision: 'adaptable'`、`score: 0.82`、`risk: 0.15`。
- `src/core/experience-work-plan.js:82-90` 的 `compileExperienceWorkPlan` 对 `adaptable` 要求 `score >= 0.95`（当前 `0.82 < 0.95`），抛出 `WORK_PLAN_NOT_APPLICABLE`。
- 引擎捕获编译错误后记录 `decision: "rejected"` / `reason: "WORK_PLAN_NOT_APPLICABLE"`，最终 `mode: "full_exploration"`、`plan: null`、`execution: null`。
- 本次未修改代码、未新建分支；测试输出中不含 API Key。

## 过程文件

- `live-test-output.log`：本次完整终端输出与错误栈
- `launch-safe-storage.cjs`：safeStorage 注入启动脚本（运行期读取，不含密钥）
