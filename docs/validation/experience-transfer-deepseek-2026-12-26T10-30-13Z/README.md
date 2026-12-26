# DeepSeek Experience Transfer 真实实验（2026-12-26 本地运行，UTC 2026-12-26T10:30Z）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 代码基线：`4f4becf6db054ed3b069db9c299c5138c1b0e672`
- 启动方式：PowerShell 下 `npm run experience:transfer:deepseek:safe-storage`
- 模型：`deepseek-flash`
- 凭据：本机 Electron safeStorage 解密后仅注入子进程环境变量，未输出、未写入仓库
- 配置：学习提取 5 次、独立生产工作流 5 个条件、迁移对照 C0 / E4 / E5、迁移类别 `adapt_transfer,negative_transfer_trap`、重复 1 次
- 退出码：`1`（`Benchmark child exited: 1`，`npm.cmd` `$LASTEXITCODE=1`）
- 完整控制台输出：见同目录 `run-output.log`（PowerShell 5.1 管道对部分中文错误包装行有编码替换，核心错误与 Node 堆栈可读）
- **`results.json`：未生成。** 实验在第一个迁移对照模型调用处失败并中止，尚未进入结果汇总与写出阶段，因此没有 `docs/validation/experience-transfer-deepseek-.../results.json`。

## 失败摘要

```
ProviderHttpError: OpenAI 兼容接口返回了空回答（model=deepseek-flash, finish_reason=length, completion_tokens=900）。
    at parseOpenAIResponse (src/core/providers/openai.js:40:11)
    at OpenAICompatibleTransport.generate (src/core/providers/openai.js:101:20)
    ...
    at async callPlanner (scripts/experience-transfer-deepseek-benchmark.mjs:1005:22)
    at async runDecisionAndPlanning (scripts/experience-transfer-deepseek-benchmark.mjs:1344:28)
    at async Object.E4 (scripts/experience-transfer-deepseek-benchmark.mjs:1822:22)
    at async runExperienceTransferBenchmark (src/core/experience-transfer-benchmark.js:177:24)
    at async main (scripts/experience-transfer-deepseek-benchmark.mjs:2312:9)
Benchmark child exited: 1
```

## 最小断点（代码静态核对，未修改代码）

- E4 的第一处模型决策调用 `runDecisionAndPlanning`（`scripts/experience-transfer-deepseek-benchmark.mjs:1344-1347`）向 `callPlanner` 传入 `maxTokens: 900`。
- `callPlanner`（`:995-1007`）直接 `await tracked.provider.generate(...)`，未捕获 provider 抛出的空回答错误。
- `parseOpenAIResponse`（`src/core/providers/openai.js:28-40`）只接受 `choices[0].message.content`；本次响应 `finish_reason=length`、`completion_tokens=900`（恰好用满 900 上限）且 `content` 为空，抛出 `PROVIDER_EMPTY`，导致整个基准进程退出。
- 该失败发生在任何迁移阶段结果落盘之前，因此本目录没有可提交的 `results.json`；`adapt_transfer` / `negative_transfer_trap` 的 C0/E4/E5 结果均未产生。

## 旧报告恢复与工作区

- 第 1 步保护的旧目录 `docs/validation/experience-transfer-deepseek-2026-12-19T11-10-16-034Z` 已在实验结束后从 `%TEMP%\starnight-preserve-experience-transfer-2026-12-19T11-10-16-034Z` 原样恢复到原路径。
- 恢复后 `git status --short` 仅显示该未跟踪旧目录；未改动源码，未提交旧目录。

## 明确不包含

- 未修改仓库代码，未自动重试真实模型实验。
- 无 `results.json`、无 C0/E4/E5 对照结果、无迁移类别通过率。
- 未运行 Learning、Adaptation、WorkPlan 专项或完整测试集。
