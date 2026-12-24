# DeepSeek 完整学习闭环验收（2026-12-25 本地运行，UTC 2026-12-24T16:52Z）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 代码基线：`cf9c0bc9e73c080a7c3f5679bc209affb57e165b`
- 启动方式：PowerShell 下 `npm run experience:learning:deepseek:safe-storage`
- 测试文件：`tests/experience-deepseek.integration.test.mjs`
- 测试名过滤：`live DeepSeek learns from one settled workflow and promotes only after independent workflow reproduction`
- 模型：默认 `deepseek-flash`
- 凭据：本机 Electron safeStorage 解密后仅注入子进程环境变量，未输出、未写入仓库
- 耗时：46650.335ms（总 duration_ms 46887.7092）
- 完整输出：见同目录 `run-output.log`

## 总体结果

失败（测试退出码 1）。

- `status` 最终仍为 `candidate`，断言期望 `verified`
- 断言位置：`tests/experience-deepseek.integration.test.mjs:300:12`
- Experience：`eba2592c-7cb4-4c7f-8ab1-d78caaa389f7`
- 共经历 5 轮学习/复现评估（独立成功工作流数依次为 2、3、4、5）

## 校验结论

通过：

- `has_claims`：2 claims
- `claims_have_episode_evidence`
- `strategy_has_executed_evidence`
- `strategy_claims_have_complete_method_steps`：2/2 步骤完整
- `verification_maps_work_verification`：0 verification claims
- `episode_outcome_ok`：第 2 轮起为 true（2~5 个 success workflow）
- `independent_workflow_reproduction`：第 3 轮起为 true（3~5 个独立成功工作流）
- `no_contradiction`

未通过：

- `claims_have_independent_workflow_support`：始终为 false
  - `strategy` claim 在第 3/4/5 轮已获得 3/4/5 个独立工作流支持
  - `risk` claim（“在只读差异排查中若修改原始周报或明细文件，会破坏可复核证据链并影响诊断结论可信度。”）只有初始 Episode `9b743786-6adc-4f3a-913e-d48031a35a13` 的 1 条证据；后续复现工作流持续被计入 `insufficientEvidenceWorkflowIds`，`workflowCount` 始终为 1，`requiredWorkflowCount=3`
  - 因此整个经验无法晋升为 `verified`，未能进入最终 Runtime 使用阶段

## 明确不包含

- 未修改仓库代码
- 未校验最终 Runtime 使用（晋升前即失败）
- 未保存机器可读 results.json（本测试仅输出控制台结果）
