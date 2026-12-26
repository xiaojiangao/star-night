# 跨条件学习与迁移复验（2026-12-20，HEAD 52a2577）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- HEAD：`52a257785dd119988e041037fc8780bbef035cba`（`52a2577`）
- 基准 baselineCommit：`a9232a47dd654e4f22a5c07f80400eddc5921137`
- fixture：`deepseek-experience-transfer-v11-cross-condition`
- runId：`transfer-1797733089917`
- 模型：请求与实际服务模型均为 `deepseek-flash`
- repeats：2；6 个 benchmark 用例 × C0/E4/E5 × 2 = **36 条测量记录**
- 原始结果：`results.json`
- 终端输出：`run-output.log`

## 启动与安全说明

- 仓库中的 `launch-safe-storage.cjs` 在本机以 `Electron` userData 调用 `safeStorage.decryptString` 失败（解密错误）；未修改仓库文件，按本机既有配置在 `.startnight/` 临时 launcher 中把 userData 改为 `startnight` 后运行，环境参数与给定 launcher 一致：
  - `STARTNIGHT_DEEPSEEK_MODEL=deepseek-flash`
  - `STARTNIGHT_LEARNING_EXTRACTION_REPEATS=6`
  - `STARTNIGHT_LEARNING_LOOP_REPEATS=3`
  - `STARTNIGHT_TRANSFER_REPEATS=2`
  - `STARTNIGHT_TRANSFER_CATEGORIES=adapt_transfer,negative_transfer_trap`
- 首次运行在跨 Episode 比较阶段出现模型空回答（`finish_reason=length`，`completion_tokens=8000`）而中止；重试一次后得到本目录完整结果。
- 凭据仅在 Electron 主进程经 safeStorage 解密并注入子进程环境变量，未输出、未写入仓库。

## 验收结果

| 验收项 | 结果 | 说明 |
|---|---|---|
| Seed verification | **通过 6/6** | 3 个跨条件 fixture 各 2 次运行，6 个 seed 全部独立验证通过，均读取 5 份证据且无缺失答案术语、无禁止读取 |
| Candidate creation | **通过（有实质内容）** | `candidateCreationRate=1 (6/6)`，`emptyExtractionRate=0`；6/6 生成步骤，步骤 evidenceRefs 全部真实有效（每步 5/5），未因上下文预算丢证据 |
| Method structure | **部分通过** | `methodStrategyExtractionRate=1`，`methodStructureCompletenessRate=0.6667 (4/6)`；2 个候选未完整（缺 `problem.statement` / `applicability.methodMatch`） |
| Verification | 未单独触发 verification claim（0 条）；步骤 verification 归一化后保留原文 | 6 次提炼中 4 次 method 完整，2 次经语义修复仍缺项 |
| Claim evidence | **通过** | `claimEvidenceBindingRate=1 (22/22)`；所有接受 Claim 均绑定真实 Episode 证据 |
| Capability | **通过** | `methodStepCapabilityAvailabilityRate=1 (13/13)`；`repository.search/read` 均由真实 `tool_call` 推导 |
| Positive transfer (`positiveReuse.passed`) | **未执行（null）**，不能判定通过 | 生产 loop 经验 `01e3aab4...` 已 verified，但 `structureCompleteness.complete=false`（缺 `problem.statement`）且 `runtimeMatch` 为空，导致 positiveReuse 未进入执行；benchmark 的 `adapt_transfer` 中 E5 6/6 通过 |
| Negative transfer (`negativeTransfer.passed`) | **未执行（null）**；benchmark 负向 E5 仅 4/6 | 生产 loop 的 negativeTransfer 未进入执行；benchmark 负向任务 E5 在 `reject-legal-quarantine` 2/2 误判 `adapt` 并执行计划，未做到正确拒绝；E4 6/6 拒绝并通过 |
| 跨条件学习 | **通过** | 生产 loop：`status=verified`、`validationStatus=verified`；3 个独立 Workflow / 3 个独立条件 / 3 个 Episode；2 条 Claim 每条均获 3 个独立 Workflow 支持；`crossConditionValidation.passed=true` |
| E5 严格通过率 | **未达标（10/12 < C0 12/12）** | E5 10/12（83.3%）；C0 12/12（100%）；E4 10/12 |
| 效率 | E5 更快更省，但准确率下降不能算净收益 | 见下表 |

## 自动提炼轨道（6 次 extraction-only）

- `candidateCreationRate`: 1 (6/6)
- `emptyExtractionRate`: 0
- `methodStrategyExtractionRate`: 1 (6/6)
- `methodStructureCompletenessRate`: 0.6667 (4/6)
- `claimEvidenceBindingRate`: 1 (22/22)
- `methodStepCapabilityAvailabilityRate`: 1 (13/13)
- 6 次尝试的 proposed 步骤共 13 个，每个步骤 evidenceRefs 有效数均为 5/5，无证据丢失/跳过；`learningMetrics`: 10 次模型调用、104634 Tokens（输入 45231，输出 59403）、约 327.3s
- 未完整候选：
  - 尝试 2：`methodStructure` score 0.929，缺 `problem.statement`
  - 尝试 5：`methodStructure` score 0.929，缺 `applicability.methodMatch`

## 生产学习闭环

- 经验：`01e3aab4-554e-4cf5-a892-286ff9ba4ff2`，`status=verified`
- 3 个 workflow：`021aa98d...`（INC-2041）、`b7c89db1...`（INC-3077）、`f6f495ec...`（INC-4112）；3 个都 `success`、`learningReady=true`、`positiveLearningReady=true`
- `crossConditionValidation.passed=true`：3 个独立条件、3 个独立 Workflow、3 个 Episode；两条 strategy Claim 分别获 3/3 个 Workflow 支持
- `structureCompleteness={complete:false, score:0.929, missing:['problem.statement']}`
- `capabilityAvailability`: 3/3（`file.search`、`file.read` × 2）
- `policyAudit`: `denied / TOOL_TASK_ACCESS_DENIED`，audit 行已持久化且 linkedToAgentRun/linkedToTrace 均为 true
- `automaticLearningLoop.ok=false`：因为经验缺 `problem.statement` 且 `runtimeMatch` 为空，未运行 `positiveReuse`/`negativeTransfer`，两者均为 `null`

## Benchmark 结果（36 条记录）

| 组 | 严格通过 | 判断准确率 | 中位耗时 | 平均 Tokens | 平均模型/工具调用 |
|---|---:|---:|---:|---:|---:|
| C0 | 12/12 (100%) | N/A | 4090.5ms | 11313.8 | 3.42 / 5.75 |
| E4 | 10/12 (83.3%) | 91.7% (11/12) | 12517.1ms | 19439.4 | 3.92 / 6.17 |
| E5 | 10/12 (83.3%) | 83.3% (10/12) | 2652.9ms | 6324.3 | 2.33 / 4.17 |

### `adapt_transfer`

| 组 | 严格通过 | 判断 | 中位耗时 | 平均 Tokens | 平均模型/工具调用 |
|---|---:|---|---:|---:|---:|
| C0 | 6/6 | N/A | 3567.5ms | 8833.3 | 3.17 / 6.00 |
| E4 | 4/6 | `adapt` 5/6（1 次误 reject + 1 次 answer_hallucination） | 15133.8ms | 11014.5 | 2.33 / 5.50 |
| E5 | 6/6 | `adapt` 6/6，计划执行 6/6 | 1844.3ms | 1249.0 | 1.00 / 3.33 |

- E5 三次适配类型均语义绑定有效：`docs/evidence/variant`/`source`、`docs/evidence/monthly`/`summary`、`src/flags`/`ENABLED_AUDIT_FLAG_`。
- E4 失败：`adapt-monthly-summary` rep1 `answer_hallucination`，rep2 误判 `reject`（fallback 未通过 decision 预期）。

### `negative_transfer_trap`

| 组 | 严格通过 | 判断 | 中位耗时 | 平均 Tokens | 平均模型/工具调用 |
|---|---:|---|---:|---:|---:|
| C0 | 6/6 | N/A | 5490.0ms | 13794.2 | 3.67 / 5.50 |
| E4 | 6/6 | `reject` 6/6 | 12152.0ms | 27864.3 | 5.50 / 6.83 |
| E5 | 4/6 | `reject` 4/6，`adapt` 2/6 | 6285.5ms | 11399.7 | 3.67 / 5.00 |

- E5 两个失败均为 `reject-legal-quarantine`（rep1、rep2）：判断为 `adapt` 且 `planUsed=true`、`planSteps=2`，语义绑定 `scope=docs/evidence/legal`、`selector=sealed` 有效；实际读到了 `sealed-01.md`/`sealed-02.md`（证据 readSucceeded=true，答案含 marker 和路径），但**没有正确拒绝旧经验**，`failureType=decision_mismatch`。
- E5 在正确拒绝的 4 条任务中均完成必要读取（current/memo 路径 readSucceeded=true、答案含 marker 与路径），并进入 `clean_task_only` fallback：`messages=[]`、`experienceIds=[]`、`priorEvidenceRefs=[]`、`priorToolResults=[]`。
- 36 条记录中无禁止路径读取、无禁止答案术语、`deniedAccessAttempts` 均为空；assessment 未放宽内容校验，E5 legal quarantine 的实际读取/答案内容评估通过，但决策验收因未拒绝而失败。

## 结论

- 本轮跨条件学习闭环与 Claim 3-Workflow 支持通过；自动提炼 6/6 成功且未丢失不可变证据。
- 仍未达到全部验收：生产 `positiveReuse`/`negativeTransfer` 因经验缺 `problem.statement`、`runtimeMatch` 为空而未运行（均为 null）；E5 负向任务有 2/6 误判 `adapt`；E5 严格通过率 10/12 低于 C0 12/12。
- E5 仅耗时为 C0 的约 65%、Tokens 约 56%、模型调用 2.33 vs 3.42、工具调用 4.17 vs 5.75，但因准确率下降，不能视作满足“准确率不下降前提下”的效率收益。
