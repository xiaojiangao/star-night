# WorkPlan DeepSeek 3 次重复基准结果（2026-12-17）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 运行时代码基线：`36ec56c8bcba877e75a771976aeeb5cc370ac127`（`36ec56c`）
- fixture：`deepseek-curated-workplan-readonly-v2`
- runId：`work-plan-1797510891550`
- repeats：3
- 执行顺序：`alternating_per_case_repeat`
- 规模：2 个任务家族 × D1–D5 × C0/E1 × 3 次重复 = **60 条测量记录**；另有 10 次真实 DeepSeek C0 种子运行
- provider：`deepseek`；请求模型与实际服务模型均为 `deepseek-flash`
- 原始结果：`results.json`；成功运行输出：`run-output.log`

## 运行过程

- 本地通过 Electron safeStorage 解密已有凭据，仅注入子进程环境变量；密钥未输出、未写入仓库。
- 执行环境：`STARTNIGHT_DEEPSEEK_MODEL=deepseek-flash`、`STARTNIGHT_WORK_PLAN_REPEATS=3`、`STARTNIGHT_WORK_PLAN_BASELINE_COMMIT=36ec56c8bcba877e75a771976aeeb5cc370ac127`。
- 前两次启动均因种子任务未通过独立验证而中止，未产出结果文件；失败日志保存在 `failed-attempts/`：
  1. `attempt-1-work-plan-d4-seed-failure.log`：`work-plan-d4`，`incomplete_read`，`docs/evidence/d4/item-01.md`，答案包含 marker 与路径，但最后一次读取未包含 marker。
  2. `attempt-2-symbol-audit-d4-seed-failure.log`：`symbol-audit-d4`，`incomplete_read`，`src/flags/d4/flag-01.js`，答案包含 marker 与路径，但最后一次读取未包含 marker。
- 第 3 次运行 10 个种子任务全部通过独立验证，并完成 60 条测量记录。

## 总结果

| 指标 | C0_FULL_AGENT | E1_EXPERIENCE_RUNTIME |
|---|---:|---:|
| 严格通过 | 29/30 (96.67%) | 30/30 (100%) |
| 失败类型 | `incomplete_read`: 1 | 无 |
| 中位耗时 | 7191.82ms | 24.37ms |
| 总耗时 | 226007.0ms | 1738.6ms |
| 平均 Tokens | 34644.0（输入 32829.0 + 输出 1815.0） | 0 |
| 平均输入 Tokens | 32829.0 | 0 |
| 平均输出 Tokens | 1815.0 | 0 |
| 平均模型调用 | 4.77 | 0 |
| 平均工具调用 | 9.47 | 3.5 |
| 重试 | 0 | 0 |
| 计划使用率 | 0% | 100% |
| Experience 使用 | 0/30 | 30/30（覆盖 10 个 Verified Experience） |

种子阶段共 49 次模型调用、95 次工具调用、410902 Tokens、0 次重试；10 个种子运行均产出 AgentRun、Episode、证据引用并转为 Verified Experience。

## 分难度结果

| 难度 | C0 通过 | E1 通过 | C0 平均 Tokens | C0 耗时中位数 | E1 耗时中位数 | Token 节省 | 耗时节省 |
|---|---:|---:|---:|---:|---:|---:|---:|
| D1 | 6/6 | 6/6 | 18511.2 | 6164.46ms | 16.98ms | 18511.2 | 6147.49ms |
| D2 | 6/6 | 6/6 | 23215.5 | 6607.93ms | 20.12ms | 23215.5 | 6587.81ms |
| D3 | 6/6 | 6/6 | 35368.0 | 7010.68ms | 25.75ms | 35368.0 | 6984.93ms |
| D4 | 6/6 | 6/6 | 46082.7 | 8759.71ms | 30.19ms | 46082.7 | 8729.52ms |
| D5 | 5/6 | 6/6 | 50042.7 | 8705.53ms | 32.33ms | 50042.7 | 8673.20ms |

难度收益斜率：Token 节省 `+8593.02 / 难度级`，输入 Token 节省 `+8352.47 / 难度级`，输出 Token 节省 `+240.55 / 难度级`，耗时节省 `+719.31ms / 难度级`，模型调用节省 `+0.18 / 难度级`，工具调用节省 `-0.75 / 难度级`。`savingsGrowWithDifficulty = true`。

## 分任务族结果

| 家族 | 臂 | 严格通过 | 失败类型 | 中位耗时 | 平均 Tokens | 平均工具调用 |
|---|---|---:|---|---:|---:|---:|
| `multi-file-evidence-read` | C0 | 15/15 | 无 | 7392.95ms | 42489.7 | 10.4 |
| `multi-file-evidence-read` | E1 | 15/15 | 无 | 20.74ms | 0 | 3.0 |
| `code-symbol-audit` | C0 | 14/15 | `incomplete_read`: 1 | 6991.58ms | 26798.3 | 8.53 |
| `code-symbol-audit` | E1 | 15/15 | 无 | 32.36ms | 0 | 4.0 |

## E1 链路核验

- 30/30 条 E1 记录：`planUsed = true`、`experienceIdsUsed` 非空、`modelCalls = 0`、`evidenceRefs` 非空。
- 10 个 Experience ID 与 10 个基准任务一一对应。
- 代码路径确认：`AgentRuntime → WorkPlanRuntime → CapabilityRuntime → ToolRuntime`（只读能力绑定，无模型回退）。
- 相关确定性测试：25/25 通过（`experience-work-plan-runtime`、`experience-work-plan-benchmark`、`project-experience-work-plan`、`agent-runtime-work-plan`、`experience-transfer-capability-runtime`）。

## 失败案例

- 测量阶段：`symbol-audit-d5` / C0 / repeat 3 / `incomplete_read`，`src/flags/d5/flag-01.js` 的最后一次读取未包含 marker；最终答案包含正确 marker 与路径。该次 4 次模型调用、11 次工具调用、31213 Tokens、8498.28ms。
- 中止尝试：见 `failed-attempts/` 下两份日志，均为种子阶段 `incomplete_read`，答案包含 marker 与路径，但最后一次读取未包含 marker。
- 归因边界：验证器按路径保留最后一次读取的文本；若模型先完整读取、后又以行区间或截断方式重读，可能出现“答案正确但计入 `incomplete_read`”。现有诊断未保存读取参数，无法确认是真实漏读还是该验证语义导致的误判。

## 验收门

```json
{
  "qualityGatePassed": true,
  "difficultyBenefitsGrow": true,
  "efficiencyImproved": true
}
```

## 边界与注意事项

- 本轮未修改运行时代码；仅执行实验并提交结果与过程日志。
- 未验证自动 Experience 提取质量；种子 Experience 由真实 DeepSeek C0 运行整理并独立验证产生。
- 工具调用节省斜率（`-0.75`）为负，不能宣称工具调用节省随难度单调增长；Token 与耗时节省随难度增长成立。
- 实验为受控只读基准，不代表写操作、网络操作或跨项目迁移表现。
