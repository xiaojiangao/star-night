# 自动学习闭环 DeepSeek 实验（2026-12-18，HEAD 9a52301）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 代码基线：`9a52301ac1dda0c18ab518e1bf1f02b58a747f40`（`9a52301`）
- fixture：`deepseek-experience-transfer-v8`
- runId：`transfer-1797603768818`
- 模型：请求与实际服务模型均为 `deepseek-flash`
- 配置：`STARTNIGHT_LEARNING_LOOP_REPEATS=3`、`STARTNIGHT_LEARNING_EXTRACTION_REPEATS=6`、`STARTNIGHT_TRANSFER_REPEATS=2`、`STARTNIGHT_TRANSFER_CATEGORIES=adapt_transfer,negative_transfer_trap`
- 凭据：本机 Electron safeStorage 解密后仅注入子进程环境变量，未输出、未写入仓库

## `automaticLearningLoop` 结果

```json
{
  "ok": false,
  "status": "error",
  "error": "工作流经验候选提炼失败：OpenAI 兼容接口返回了空回答。"
}
```

- 本轮已越过上一轮种子 Settlement `unverified` 的断点，进入学习提炼阶段。
- 因 DeepSeek 兼容接口返回空回答，学习提炼失败，循环提前退出。
- 结果中未生成 `validation`、`positiveReuse`、`negativeTransfer`，后续正向复用与负向迁移检查未执行到。

## 同轮其他轨道

| 轨道/臂 | 结果 |
|---|---|
| 自动提炼 | `candidateCreationRate=0.8333`（5/6）、`methodStrategyExtractionRate=0.6667`、`methodStructureCompletenessRate=0.6667`、`claimEvidenceBindingRate=0.9524`（20/21）、`methodStepCapabilityAvailabilityRate=1.0`（9/9） |
| C0 | 11/12（`negative_transfer_contamination: 1`） |
| E4 | 12/12（100%），正向 6/6 adapt、负向 6/6 reject，decisionAccuracy 1.0 |
| E5 | 12/12（100%），正向 6/6 adapt、负向 6/6 reject，decisionAccuracy 1.0 |

自动提炼轨道消耗：耗时 354691.3ms，模型调用 9 次，Token 89114（输入 33598 / 输出 55516）。

## 过程文件

- `results.json`：完整结果
- `run-output.log`：完整终端输出
- `launch-safe-storage.cjs`：safeStorage 注入启动脚本（运行期读取，不含密钥）

## 备注

- 输出与启动脚本不含 API Key。
- 本次未修改代码、未新建分支。
