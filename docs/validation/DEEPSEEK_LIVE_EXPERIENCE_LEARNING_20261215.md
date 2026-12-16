# DeepSeek 真实经验学习验证记录（2026-12-15）

## 范围

- 分支：`feat/experience-learning-provider`
- 测试提交：`22dbeca`
- Provider：`deepseek`
- 模型：`deepseek-chat`
- Base URL：`https://api.deepseek.com`
- 验证链路：真实 DeepSeek 调用 → Episode 学习 Job → Candidate Experience 持久化

## 结果

### 1. 分支自带 live 集成测试

- 文件：`tests/experience-deepseek.integration.test.mjs`
- 结果：`1/1 pass`
- 测试主体耗时：`2617ms`
- 说明：测试使用临时项目库，结束后清理

### 2. 详细链路运行

| 字段 | 值 |
|---|---|
| runId | `e4fd63ac-0bb0-4dd3-a9f0-e05364585e81` |
| episodeId | `9803ec07-3816-4c00-9780-94ce93200964` |
| Episode outcome | `success` |
| Episode snapshot hash | `90cc4bc10e0a0a84159ca9b985612c09efec7450f33f8bfab4899cb043499af1` |
| jobId | `170768e1-19e2-44b1-ab97-48ea1fee7d5c` |
| Job status | `done` |
| 调度到完成耗时 | `1273ms` |
| experienceId | `c63277b7-88a9-4ba1-90bd-a5883e90b3d7` |
| 经验状态 | `candidate` |
| 经验标题 | 整理项目报表前的数据来源与口径确认 |

生成的 `fact` Claim（3 条，`rejectedClaims = []`）：

1. 该任务最终状态为成功，并经过工作验证。
   - 证据：`work_verification:e4fd63ac-0bb0-4dd3-a9f0-e05364585e81`
2. 执行过程中调用 `document.read` 读取文档，工具调用状态为成功且无错误。
   - 证据：`tool_call:a04bc345-eea2-4414-ba41-14c126131afa`
3. 任务目标为整理项目报表，要求在生成报表前先确认数据来源、统计口径和时间范围。
   - 证据：`agent_run:e4fd63ac-0bb0-4dd3-a9f0-e05364585e81`

Job Verifier：`generic / result-present` 通过，仅表示学习结果已持久化，**不代表经验已验证、成熟或可检索**。

完整结构化结果见同目录 `DEEPSEEK_LIVE_EXPERIENCE_LEARNING_20261215.json`。

## 凭证与证据边界

- 测试使用本机已配置的 DeepSeek Provider Profile（`deepseek-2a5adce5`），通过 Electron `safeStorage` 在进程内解密，仅注入子进程环境变量；未输出或写入本记录。
- 原始 SQLite 验证证据保存在 Git 之外，其 SHA-256 为：
  `7f878550ea8f0beabd3051ea82f08cffdbd82f99bd6f19d3ebc161db5bad87ea`
- 当前经验仍为 `candidate`：未调用 `validateCandidate`，不会进入检索注入，也不代表跨条件成熟度验证通过。
