# Round 12 单轮真实链路验证记录（2026-12-16）

## 测试基线

- 分支：`feat/round12-six-arm-validation`
- 实际运行提交：`5559ccfe0a86ff2f5bc0529b962c824ceb0d3def`（`5559ccf`）
- fixture 版本：`star-night-repository-v1`
- 运行 ID：`round12:7c5d15a3-bd7c-425e-b7f6-7ef5d71eca5c`
- 运行命令：

```powershell
$env:STARTNIGHT_ROUND12_REPEATS = "1"
npm run round12:run
```

- 真实本地 StarNight 服务 + 配置于本机安全存储的 DeepSeek Provider 配置
- 使用隔离临时 SQLite 数据库，结束后清理状态为 `complete`
- 未运行正式三轮

## 预检回执

```json
{
  "provider": "deepseek",
  "requestedModel": "deepseek-flash",
  "servedModel": "deepseek-flash",
  "fallbackDisabled": true,
  "latencyMs": 288.385,
  "inputTokens": 99,
  "outputTokens": 28,
  "totalTokens": 127,
  "responseMatchesProbe": true
}
```

## 结果汇总

规模：15 个任务 × 6 个实验臂 × 1 次重复 = **90 个试次**。

| 实验臂 | 通过/试次 | 准确率 | 中位耗时 (ms) | 平均 Tokens | 平均模型调用 | 平均工具调用 |
|---|---:|---:|---:|---:|---:|---:|
| C0 | 15/15 | 100% | 14079.945 | 80857.2 | 6.2 | 9.87 |
| C1 | 15/15 | 100% | 2.488 | 0 | 0 | 0 |
| T1 | 0/15 | 0% | 21.671 | 0 | 0 | 1.0 |
| T2 | 0/15 | 0% | 21.574 | 0 | 0.6 | 1.0 |
| T3 | 10/15 | 66.7% | 28851.519 | 59892.07 | 6.27 | 7.93 |
| CAPABILITY_ONLY | 15/15 | 100% | 14.86 | 0 | 0 | 2.0 |

## 失败观察

- **T1（0/15）**：全部 15 次为 `argument_binding_failed`。
- **T2（0/15）**：
  - 6 次 `argument_binding_failed`
  - 9 次 `bounded_model_failed: No verified search results are available for bounded path selection.`
- **T3（10/15）**：
  - 4 次 `final_answer` 未通过最终校验
  - 1 次 `d2-03-agent-shadow-hook` 出现 `tool_failure`
  - 失败用例：`d1-01-package-runtime`、`d2-02-fingerprint-learning`、`d2-03-agent-shadow-hook`、`d3-03-agent-lifecycle`、`d4-02-work-verification`

## 最小根因判断（针对 5559ccf）

Experience 策略步骤未显式提供 `id`，`buildExperienceExecutionPlan` 生成 `step-1`、`step-2`；Round 12 只读 Capability 和 bounded resolver 仍按 `completedSteps.search` 查找上一步输出，导致：

- T1 第二步 `file.read` 无法绑定搜索结果，出现 `argument_binding_failed`
- T2 D3/D4/D5 bounded 子任务拿不到候选路径
- `CAPABILITY_ONLY` 使用显式 `search`/`read` 步骤 ID，因此 15/15 正常

证据上传时分支已前进到 `f9ca9a4`，包含后续提交 `b6385fb`（按能力解析已验证的 search 依赖）和 `f9ca9a4`（补充测试）；本目录中的结果 JSON 仍是 `5559ccf` 当时真实运行产生的原始数据，未修改。

## 原始结果文件

- `round12_7c5d15a3-bd7c-425e-b7f6-7ef5d71eca5c.json`

该文件原本位于被 `.gitignore` 忽略的 `.startnight/round12-results/`，现归档到本目录以便追踪。
