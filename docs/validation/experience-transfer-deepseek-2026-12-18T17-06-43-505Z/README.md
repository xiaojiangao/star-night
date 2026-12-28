# 自动学习闭环 DeepSeek 实验（2026-12-18，HEAD da84bdf）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 代码基线：`da84bdfa894928c6badd37b43cd40e8b5b1e35bf`（`da84bdf`）
- fixture：`deepseek-experience-transfer-v8`
- runId：`transfer-1797613186622`
- 模型：请求与实际服务模型均为 `deepseek-flash`
- 配置：`STARTNIGHT_LEARNING_LOOP_REPEATS=3`、`STARTNIGHT_LEARNING_EXTRACTION_REPEATS=6`、`STARTNIGHT_TRANSFER_REPEATS=2`、`STARTNIGHT_TRANSFER_CATEGORIES=adapt_transfer,negative_transfer_trap`
- 凭据：本机 Electron safeStorage 解密后仅注入子进程环境变量，未输出、未写入仓库

## `automaticLearningLoop` 结果

```json
{
  "ok": false,
  "status": "error",
  "error": "工作流经验候选提炼失败：模型返回的 JSON 无法解析。"
}
```

- 失败发生在学习提炼阶段；错误被外层捕获后，结果中只保留 `ok/status/error`，未生成 `loopRuns`、`validation`、`positiveReuse`、`negativeTransfer` 等字段。
- 可能原因：DeepSeek 返回的提炼结果（包括格式修复重试后）仍不是合法 JSON，被安全失败处理拒绝；重试次数与失败响应正文在当前结果中不可见。

## 7 项验收重点状态

| 验收项 | 结果 |
|---|---|
| 自动提炼：3 次真实任务成功并产生有结构经验 | 未完成：学习闭环在提炼阶段报 JSON 无法解析 |
| 独立证据：每条 Claim ≥2 个独立 Workflow 支持 | 未执行到 |
| 生命周期：晋级 Verified | 未执行到 |
| Capability：抽象身份动态绑定并实际执行成功 | 未执行到 |
| 正向复用：WorkPlan 成功、验证通过、使用记录正确 | 未执行到（未生成 `positiveReuse`） |
| 负向迁移：拒绝旧经验、干净回退 | 未执行到（未生成 `negativeTransfer`） |
| 效率指标 | 完整闭环未产出；同轮其他轨道数据已保存 |

## 同轮其他轨道

- 自动提炼轨道：`candidateCreationRate=0.8333`（5/6）、`methodStrategyExtractionRate=0.8333`、`methodStructureCompletenessRate=0.8333`、`claimEvidenceBindingRate=0.8148`（22/27）、`methodStepCapabilityAvailabilityRate=1.0`（12/12）
- 迁移对照：C0 12/12、E4 12/12（`decisionAccuracy=0.9167`）、E5 12/12（`decisionAccuracy=1.0`）
- 提取轨道消耗：耗时 337198.93ms，模型调用 9 次，Token 88981（输入 33616 / 输出 55365）

## 过程文件

- `results.json`：完整结果
- `run-output.log`：完整终端输出
- `launch-safe-storage.cjs`：safeStorage 注入启动脚本（运行期读取，不含密钥）

## 备注

- 输出与脚本不含 API Key。
- 本次未修改代码、未新建分支。
