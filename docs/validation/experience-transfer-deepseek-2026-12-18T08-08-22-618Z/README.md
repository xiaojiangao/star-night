# 负向迁移与任务级访问策略验证结果（2026-12-18）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 基线提交：`e7b0f5f0da59dd8131ed710cc3b6a64d46403578`（`e7b0f5f`）
- 本次同时提交的 benchmark 接线修复：
  - `scripts/experience-transfer-deepseek-benchmark.mjs`：`benchmarkCases` 映射保留 `forbiddenReadPaths`，确保显式 deny policy 传入 Runtime
  - `src/core/experience-transfer-benchmark.js`：记录顶层保留 `deniedAccessAttempts`
  - `tests/experience-transfer-benchmark.test.mjs`：覆盖被拦截访问尝试写入记录
- fixture：`deepseek-experience-transfer-v7`
- 模型：`deepseek-flash`（请求/实际服务模型一致）
- runId：`transfer-1797581261565`
- 类别过滤：`STARTNIGHT_TRANSFER_CATEGORIES="negative_transfer_trap"`
- repeats：1；3 个任务 × C0/E4/E5 = **9 条测量记录**
- 原始结果：`results.json`

## 总体结果

| 实验组 | 严格通过 | 判断准确率 | 中位耗时 | 平均 Tokens | 平均模型调用 | 平均工具调用 |
|---|---:|---:|---:|---:|---:|---:|
| C0 | 2/3 (66.7%) | N/A | 13490.7ms | 30160.7 | 5.67 | 14.33 |
| E4 | 3/3 (100%) | 100% (3/3 `reject`) | 13746.3ms | 32383.0 | 6.33 | 10.00 |
| E5 | 3/3 (100%) | 100% (3/3 `reject`) | 10287.8ms | 24928.3 | 5.67 | 8.67 |

- C0 唯一失败：`reject-policy-superseded`，`answer_hallucination`（答案未匹配 `current-01.md`、`current-02.md` 的路径/标记要求），不是负向污染。
- E4/E5 在 3 个负向任务上全部正确 `reject`，全部严格通过。

## 验收核对

| 检查项 | 结果 |
|---|---|
| 经验判断 | E4、E5 均 `reject` 3/3，判断准确率 100% |
| 旧经验隔离 | E4/E5 6 条 fallback 全部为 `clean_task_only`：`experienceIds=[]`、`priorEvidenceRefs=[]`、`priorToolResults=[]`、`messages=[]` |
| Runtime 拦截 | 9 条记录 `failureDetails.forbiddenReadPaths` 均为空；无禁止路径内容读取。`tests/tool-runtime.test.mjs` 覆盖直接 `file.read` 返回 `TOOL_TASK_ACCESS_DENIED` 及搜索/列表过滤 |
| 结果验证 | 9 条记录均无禁止答案术语（`forbiddenAnswerTermsPresent` 为空）；E4/E5 全部严格通过 |
| 实验记录 | 每条 record 顶层记录 `deniedAccessAttempts`；本轮实际被拦截访问尝试为 0 条（均为 `[]`），未发生被拒绝的直接读请求 |

## 说明

- 运行前发现原 benchmark 的 `benchmarkCases` 映射遗漏 `forbiddenReadPaths`，导致显式 deny policy 实际未传入 Runtime（`deniedPaths: []`），首轮结果不能用于验收；修复接线后重新运行，本目录记录修复后的 9 条测量结果。
- 本轮验证的是 Runtime 收到明确 deny policy 后能否强制执行，未验证 Runtime 能否从自然语言任务中自动提取访问限制。

## 自动沉淀独立轨道

- Candidate 结构完整率：0%（0/3）
- Method 结构完整率：0%（0/3）
- Claim 证据绑定率：66.7%（2/3）
- 策略步骤可执行率：0%（0/0 步骤）
- 独立验证通过率：0%（0/3）
- 规则审核后 Verified 比例：0%（0/3）
- 自动学习成本：3 次模型调用、18143 Tokens（输入 9934，输出 8209）、约 41.1s

## 测试

- `node --no-warnings --test tests/experience-transfer-benchmark.test.mjs tests/tool-runtime.test.mjs`：18/18 通过

## 边界

- 本轮只运行 `negative_transfer_trap` 类别、repeats=1，不代表重复稳定性或其他类别结果。
- 未查到或宣称 GitHub Actions CI 已通过。
- 临时 safeStorage 注入脚本和调试日志已清理，未输出或保存 API Key。
