# Round 12 下一次实验准备审计（2026-12-16）

## 目的

在正式三轮 270 试次之后，先完成一轮新的 90 试次回归。此轮不改变六臂定义，不改变只读工具边界、DeepSeek 模型身份门禁或任务夹具范围；修正已证实的证据不完整、bounded token 预算观测缺失，并补充 T3 分阶段检索归因；不改变六臂定义、只读边界或模型身份门禁。

## 正式三轮原始数据的复核结论

基线结果：`round12:86387e45-c3bd-40e5-bcd5-d7f94bf794b7`，运行代码提交 `dade051`，15 tasks × 6 arms × 3 repeats = 270 trials。

| Arm | 严格通过 | 任务答案正确 | Gold Experience 命中 | 解释 |
|---|---:|---:|---:|---|
| C0 | 43/45 | 43/45 | N/A | 纯模型基线 |
| C1 | 45/45 | N/A | 45/45 match | Shadow 只测检索匹配，不测任务答案 |
| T1 | 45/45 | 45/45 | 45/45 | 经验确定性执行 |
| T2 | 37/45 | 37/45 | 45/45 | 经验命中正确；8 次被 bounded-model 预算挡住 |
| T3 | 35/45 | 41/45 | 39/45 | 任务回答与经验检索必须分开看 |
| CAPABILITY_ONLY | 45/45 | 45/45 | N/A | 仅验证 Capability/Tool 执行路径 |

### 失败分类

- T2：8 次失败中，5 次为 bounded model token-limit guard，3 次为输入估算超出 EEP input-token budget。T2 的 45/45 Gold Experience 命中率说明这些失败不是经验匹配缺失。
- T3：任务答案 41/45；Gold Experience 命中 39/45；两者同时满足 35/45。即 6 次回答正确但没有命中 Gold Experience，4 次命中 Gold Experience 但任务答案没有通过。另有 1 次 max_tool_calls，已计入任务答案未通过。
- D1 package 任务的旧答案校验要求精确出现 JSON 子串 `"type": "module"`，把“module type is module / ESM”这种语义正确答案判错。这是验证器格式误判，不应放宽源码证据或版本值要求。
- C1 的 45/45 是匹配准确，不是任务准确率。此前把它与执行臂的任务通过率并列解释会产生误导。

## 本次代码修正

- 评测夹具版本提升为 `star-night-repository-v3`。v2 的单轮结果保持不可变；v3 包含多字段源码证据校验、bounded prompt 收敛、真实 token 超限遥测，以及 T3 分阶段检索诊断。

1. **T2 bounded path selection 输入收敛**
   - 只消费已验证的 `file.search` 步骤结果。
   - 当任务给出文件名时优先精确匹配 basename；给出目录标识时优先匹配路径片段。
   - 仅向模型发送最多 2 个候选，每个 preview 最多 96 字符，evidenceQuery 最多 80 字符；按更保守的字符/Token 估算（`ceil(serialized.length / 3) + 320`）执行原有 512 输入 Token 门禁。模型仍只能在 verified path 范围内选择，输出仍需经过 allowlist 校验。
   - 没有候选时保留原有失败关闭行为，不允许模型臆造路径。

2. **任务答案与 Experience 检索指标分离**
   - verifier 必须显式返回 `taskCorrect` 与 `experienceMatch`，不得再用 verifier `passed` 代替答案正确率。
   - `executionComplete` 要求 Agent 明确以 `succeeded` 结束，且没有工具失败或 partial / token-limit / max-step 终止。
   - `strictPass` 要求独立 verifier 通过、任务答案正确、执行完整；T1/T2/T3 还必须有 Gold Experience 的实际成功执行归因。
   - 汇总分开报告 `taskAccuracy`、`verifierPassRate`、`executionCompleteRate`、`experienceMatchRate`、`strictPassRate`；C1 不参与任务准确率和 Strict Pass。
   - 这使 T3 可以准确区分“答案错误”和“检索/注入错配”，不再把二者混成一个准确率。

3. **package.json 语义校验**
   - 要求答案同时包含 `type`、`module` 和准确版本 `0.1.0`。
   - Gold source evidence 仍要求包含 `"type": "module"`、`"version"`、`"0.1.0"`。
   - 测试覆盖语义正确答案、错误版本和错误 Experience 命中。

4. **回归测试**
   - bounded resolver 精确文件名聚焦、候选数量/preview 截断和保守输入估算。
- 多字段源码证据必须全部满足才允许 Capability 步骤 verified。
- bounded token 超限必须保留真实 Token 用量和超限方向。
- T3 必须持久化 lexical candidate / fingerprint match / presented 三阶段检索诊断；`presented` 不再被当作 `used`，只有真实 `adopted` 且工具成功执行的 Experience 才计入使用归因。
- Gold 标签改为任务级机制标注：`d3-03-agent-lifecycle` 使用 Agent Run / Episode 生命周期经验，`d4-02-work-verification` 使用技术验证 / 用户验收经验；不再按难度桶给同一 Gold。
- 为同文件名但不同执行机制增加负迁移回归，保持 fingerprint 阈值不变。
   - Shadow-only 匹配指标不能进入 task accuracy。
   - 任务正确但 Experience 不匹配时，分别记录两项，不误报总体成功。

## 下一轮实验流程

### Gate A：CI

- Architecture lint 必须通过。
- Experience Foundation 全量测试必须通过。
- 不允许带着失败或未完成的 CI 让用户启动 DeepSeek 试验。

### Gate B：本机单轮 90 试次

用户拉取此分支最新提交并确认工作区干净后，按顺序执行：

```powershell
npm run round12:provider-preflight
$env:STARTNIGHT_ROUND12_REPEATS = "1"
npm run round12:run
```

运行器将执行真实 DeepSeek preflight，要求 requestedModel = servedModel = `deepseek-flash`、fallbackDisabled=true。输出 JSON 应包含 15 cases × 6 arms = 90 records、fixtureVersion=`star-night-repository-v4`，并包含 `taskAccuracy`、`executionCompleteRate`、`experienceMatchRate`、`strictPassRate` 指标及 T3 的 `experienceRetrievalDiagnostics`。`passed`/`verifierPassRate` 仅保留为独立 verifier 维度，不替代任务准确率。T2 失败记录必须包含真实 token 使用量与超限方向。

### Gate C：结果审计

- T1 仍需保持零模型调用与独立证据验证。
- T2 应不再出现候选 preview 膨胀造成的 input budget overflow；若仍触发 token-limit guard，按记录的 `inputTokens/outputTokens/maxInputTokens/maxOutputTokens` 确认具体超限方向，不能直接扩大预算。
- `d1-01-package-runtime` 的 T1/T2/CAPABILITY_ONLY 均必须在独立证据摘要中包含 module type 与版本号，不能只靠回答文本补齐。
- T3 分别报告任务答案正确率、Gold Experience 实际成功使用率和严格联合通过率；逐个对照 lexicalCandidateIds、fingerprintMatchedIds、presentedIds、adopted / executed 归因，定位漏命中发生在哪一阶段。
- 对所有执行臂，`executionStatus=partial`、`terminationReason=max_tokens/tool_failure/max_steps` 或 `toolFailureCount>0` 必须使 Execution Complete 与 Strict Pass 失败，即使答案内容碰巧正确。
- C1 只报告 Recall@K / Precision@K，不报告任务准确率。
- C0 与 CAPABILITY_ONLY 保持无 Experience 污染。

### Gate D：正式三轮

只有 90 试次完整结束、结果文件落盘、cleanup=complete、无模型身份漂移且失败分类已复核，才启动 repeats=3 的 270 试次。

## 明确不做

- 不合并 PR #26 / #27。
- 不放宽 DeepSeek served-model 身份校验。
- 不把候选路径预算问题通过无上限扩大 token budget 掩盖。
- 不把 C1 Shadow 命中率当作任务准确率。
- 不因 T1/CAPABILITY_ONLY 都达到 100% 就宣称 Experience 已证明优于 Capability-only；下一轮仍要比较准确率、时间、Token 和难度分层结果。
