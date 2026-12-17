# PR #33 第三次真实 DeepSeek 集成测试记录（2026-12-17）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 运行时代码基线：`47b2093`（PR #33 最新 head）
- 模型：`deepseek-flash`
- 凭据：本机 Electron safeStorage 解密后仅注入子进程环境变量，未输出、未写入仓库
- 启动方式：`npx electron docs/validation/experience-deepseek-integration-2026-12-17T13-56-45Z/launch-safe-storage.cjs`
- 测试命令：`node --no-warnings --test tests/experience-deepseek.integration.test.mjs`

## 运行结果

- tests：2
- pass：1
- fail：1
- exit code：1
- duration：33314.55ms

| 测试 | 结果 | 耗时 |
|---|---|---:|
| `live DeepSeek completes Episode → candidate Experience persistence` | PASS | 9291.89ms |
| `live DeepSeek learns from one settled workflow and promotes only after independent workflow reproduction` | FAIL | 23817.08ms |

## 第三阶段规划诊断

失败位置：`tests/experience-deepseek.integration.test.mjs:299`

```json
{
  "planning": {
    "mode": "full_exploration",
    "reason": "no_candidate_selected",
    "candidateCount": 1,
    "candidateExperienceIds": ["1d4a7e0a-d236-4888-ad4f-55cdce30842d"],
    "decisions": [
      {
        "experienceId": "1d4a7e0a-d236-4888-ad4f-55cdce30842d",
        "decision": "rejected",
        "reason": "no_explicit_runtime_match_rule",
        "score": 0
      }
    ],
    "rejectedExperienceIds": ["1d4a7e0a-d236-4888-ad4f-55cdce30842d"]
  },
  "plan": null,
  "execution": null
}
```

断言结果：

```text
AssertionError [ERR_ASSERTION]: {"planning":...,"plan":null,"execution":null}
+ actual: undefined
- expected: 'succeeded'
at tests/experience-deepseek.integration.test.mjs:299:14
```

## 诊断结论

| 观察项 | 结果 |
|---|---|
| `workPlanPlanning.reason` | `mode = "full_exploration"`，`reason = "no_candidate_selected"`，未进入经验规划 |
| `candidateExperienceIds` | 检索到 1 个候选经验：`1d4a7e0a-d236-4888-ad4f-55cdce30842d` |
| `decisions / rejectedExperienceIds` | 经验被拒绝：`reason = "no_explicit_runtime_match_rule"`，`score = 0` |
| `workPlan` | `null`，未编译执行计划 |
| `workPlanExecution` | `null`，未执行、未验证 |

- 第一次提炼创建 Candidate、第二次独立工作流合并晋级 Verified、以及第三任务前的静态检查均通过。
- 第三阶段已检索到刚晋级的经验，但生产适用性评估因 `no_explicit_runtime_match_rule` 拒绝了自动提炼的 Runtime 匹配规则；第三个不同表述任务未触发经验规划。
- 后续真实 ToolRuntime 执行、独立验证、消费阶段 `modelCalls === 0` 等检查未执行到、未验证。
- 本次未修改代码、未新建分支，测试输出中不含 API Key。

## 过程文件

- `live-test-output.log`：本次完整终端输出与错误栈
- `launch-safe-storage.cjs`：safeStorage 注入启动脚本（运行期读取，不含密钥）
