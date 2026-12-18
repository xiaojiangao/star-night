# 自动提炼 / 迁移 / 学习闭环实验（2026-12-18，HEAD 0f3f25a）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 代码基线：`0f3f25a0a67871a63e7d834584ef844c5a2c011c`（`0f3f25a`）
- fixture：`deepseek-experience-transfer-v8`
- runId：`transfer-1797617316334`
- 模型：请求与实际服务模型均为 `deepseek-flash`
- 配置：`STARTNIGHT_LEARNING_LOOP_REPEATS=3`、`STARTNIGHT_LEARNING_EXTRACTION_REPEATS=6`、`STARTNIGHT_TRANSFER_REPEATS=2`、`STARTNIGHT_TRANSFER_CATEGORIES=adapt_transfer,negative_transfer_trap`
- 凭据：本机 Electron safeStorage 解密后仅注入子进程环境变量，未输出、未写入仓库

## 4 项重点验收

### 1. 正向复用：未通过

- Planning 选中经验：`mode=experience_plan`，`decision=direct`，`score=0.99`，`risk=0.01`
- WorkPlan 编译 3 步：
  - `search-authoritative-records` → `tool:file.search`
  - `confirm-evidence-scope` → `tool:workspace.list`
  - `read-authoritative-records` → `tool:file.read`
- 第 1 步执行失败：`status=failed`、`reason=verification_failed`、`result=null`、`evidence=[]`
- 后续步骤被阻塞：`dependency_unavailable:search-authoritative-records`
- `positiveReuse.passed=false`、`executionStatus=failed`、`verification=failed`、`toolCalls=0`、`modelCalls=0`、`experienceIdsUsed=[]`
- 未取得目标文件 `contentHash` 与验证标记；`assessment` 失败类型 `required_tool_not_used`

### 2. 负向迁移：未通过

- 没有拒绝旧经验：`planning.mode=experience_plan`，`selected score=0.99`，`rejectedExperienceIds=[]`，`experienceIdsPresented=["50ee0954..."]`
- 旧 WorkPlan 被编译并尝试执行，第 1 步失败：`executionStatus=failed`，`reason=tool_execution_failed`
- `negativeTransfer.passed=false`，`rejectionDecision=null`，`deniedAccessAttempts=[]`（未触发受限文件访问拒绝）
- 原因线索：自动提炼经验的 `runtimeMatch.excludedTerms=[]`，排除条件仅存在于 `exclusions.conditions` 自然语言中，未生效

### 3. 6 次提炼稳定性与 Verified 复用：稳定性下降；Verified 经验复用失败

| 指标 | 本次 | 上次（702d488） |
|---|---:|---:|
| `candidateCreationRate` | 0.6667（4/6） | 0.8333（5/6） |
| `methodStrategyExtractionRate` | 0.6667（4/6） | 0.6667（4/6） |
| `methodStructureCompletenessRate` | 0.3333（2/6） | 0.6667（4/6） |
| `claimEvidenceBindingRate` | 0.6364（14/22） | 0.8（20/25） |
| `methodStepCapabilityAvailabilityRate` | 0.8889（8/9） | 1.0（8/8） |

- 6 次种子均通过：全部使用 `file.search`，`forbiddenReads=[]`。
- 2 次提炼失败：
  - 第 1 次：JSON 无法解析；首次与重试响应均 `finish_reason=length, completion_tokens=8000`
  - 第 3 次：空回答；`finish_reason=length, completion_tokens=8000`，首次与重试均不可用

学习闭环：
- 3/3 真实 AgentRuntime 任务成功，3 个 settlement 均 `success + learningReady + positiveLearningReady`
- Experience `50ee0954-b1b5-4cbb-a852-af370f01714f` 经第 2、3 次 reconcile 晋级 Verified（`validationStatus=verified`，3 个独立 Workflow / 3 个 settled，最终 8 项校验全部通过）
- 结构完整 `score=1`；3 个策略步骤带真实 `tool_call:` 证据引用；静态 Capability 3/3 = 100%
- 但独立正向任务复用执行失败（见第 1 点）

### 4. 效率指标：未改善，略有上升

| 指标 | 本次（0f3f25a） | 上次（702d488） |
|---|---:|---:|
| 学习阶段耗时 | 102432.726ms | 101839.113ms |
| 学习阶段模型调用 | 3 | 3 |
| 学习阶段 Token | 32835（入 16982 / 出 15853） | 31565（入 15632 / 出 15933） |
| 提取轨道耗时 | 333889.04ms | 299196.25ms |
| 提取轨道模型调用 | 9 | 9 |
| 提取轨道 Token | 79227（入 28679 / 出 50548） | 71803（入 28666 / 出 43137） |

- 3 次真实 AgentRuntime 种子运行合计：模型调用 10 次，工具调用 23 次，输入 Token 30990，输出 Token 11205
- 正向/负向复用均因执行早期失败：`modelCalls=0`、`toolCalls=0`、Token 0
- 同轮迁移对照：C0 11/12（`answer_hallucination: 1`）、E4 11/12（`answer_hallucination: 1`）、E5 12/12

## 当前断点

1. 正向 WorkPlan 首步 `file.search` 能力验证失败（`verification_failed`，无 toolResult/evidence），后续 `workspace.list`、`file.read` 阻塞，未取得哈希与标记。
2. 负向迁移未拒绝自动经验的旧 WorkPlan：自动提炼的 `runtimeMatch.excludedTerms` 为空，排除条件停留在自然语言 `exclusions.conditions`；未触发受限访问拒绝。
3. 提炼截断：2/6 提炼因 `finish_reason=length` 且输出上限 8000 tokens 导致 JSON 截断/空回答。

## 过程文件

- `results.json`：完整结果
- `run-output.log`：完整终端输出
- `launch-safe-storage.cjs`：safeStorage 注入启动脚本（运行期读取，不含密钥）

## 备注

- 输出与脚本不含 API Key。
- 本次未修改代码、未新建分支。
