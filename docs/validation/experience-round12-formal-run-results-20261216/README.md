# Round 12 正式三轮真实链路结果（2026-12-16）

## 测试基线

- 分支：`feat/round12-six-arm-validation`
- 实际运行提交：`dade051e318c5b9458ac285215a3a5da31f783bd`（`dade051`）
- fixture 版本：`star-night-repository-v1`
- 运行 ID：`round12:86387e45-c3bd-40e5-bcd5-d7f94bf794b7`
- 运行命令：

```powershell
npm run round12:run
```

- 规模：15 个任务 × 6 个实验臂 × 3 次重复 = **270 个试次**
- 真实本地 StarNight 服务 + 本机安全存储的 DeepSeek Provider 配置
- 隔离临时 SQLite 数据库；清理状态：`complete`

## 预检回执

```json
{
  "provider": "deepseek",
  "requestedModel": "deepseek-flash",
  "servedModel": "deepseek-flash",
  "fallbackDisabled": true,
  "latencyMs": 1658.486,
  "inputTokens": 99,
  "outputTokens": 53,
  "totalTokens": 152,
  "responseMatchesProbe": true
}
```

## 结果汇总

| 实验臂 | 通过/试次 | 准确率 | 中位耗时 (ms) | 平均 Tokens | 平均模型调用 | 平均工具调用 |
|---|---:|---:|---:|---:|---:|---:|
| C0 | 43/45 | 95.6% | 17567.03 | 91047.36 | 6.62 | 10.47 |
| C1 | 45/45 | 100% | 2.48 | 0 | 0 | 0 |
| T1 | 45/45 | 100% | 28.25 | 0 | 0 | 2.0 |
| T2 | 37/45 | 82.2% | 387.19 | 73.07 | 0.6 | 1.82 |
| T3 | 35/45 | 77.8% | 28225.63 | 69052.13 | 6.67 | 8.87 |
| CAPABILITY_ONLY | 45/45 | 100% | 14.07 | 0 | 0 | 2.0 |

## 失败分布

### C0（2 次失败）

- 1 次 `d2-01-shadow-service`：`max_steps`
- 1 次 `d3-01-eep-compilation`：`final_answer`

### T2（8 次失败）

全部为 bounded model 预算限制：

- 5 次 `bounded_model_token_limit_violation`
  - `d3-03-agent-lifecycle` ×1
  - `d4-01-approval-wait` ×1
  - `d4-03-learning-attribution` ×3
- 3 次 `bounded_model_failed`
  - `d5-01-round11-evidence` ×3：`Bounded model input estimate exceeds the EEP input-token budget.`

### T3（10 次失败）

- 9 次 `final_answer` 未通过最终答案校验
  - `d1-01-package-runtime` ×2
  - `d2-02-fingerprint-learning` ×2
  - `d3-01-eep-compilation` ×1
  - `d3-03-agent-lifecycle` ×3
  - `d4-02-work-verification` ×1
- 1 次 `d5-03-readiness-gates`：`max_tool_calls`

## 关键观察

- **T1**：确定性 EEP + 只读工具链 45/45 全部通过。
- **T2**：失败集中在 bounded model 的输入/输出 token 预算限制，不是模型身份或基础设施失败。
- **T3**：准确率 77.8%，比 C0 的 95.6% 低 17.8 个百分点；平均 Tokens 约少 24%，但中位耗时更长（28.2s vs 17.6s）。
- 所有试次在冻结模型 `deepseek-flash` 下完成；未发生 served model 漂移拦截或清理失败。

## 原始结果文件

- `round12_86387e45-c3bd-40e5-bcd5-d7f94bf794b7.json`
