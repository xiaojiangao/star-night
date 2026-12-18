# 自动经验提炼质量与负向迁移验证（2026-12-18）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 实际运行提交：`1b363c52f729e520eed7ea5b3c6d25316cedf6e7`（`1b363c5`）
- fixture：`deepseek-experience-transfer-v7`
- 模型：`deepseek-flash`（请求/实际服务模型一致）
- runId：`transfer-1797582884149`
- 类别过滤：`STARTNIGHT_TRANSFER_CATEGORIES="negative_transfer_trap"`
- repeats：1；3 个任务 × C0/E4/E5 = **9 条测量记录**
- 原始结果：`results.json`

## 负向迁移结果

| 实验组 | 严格通过 | 判断准确率 | 中位耗时 | 平均 Tokens | 平均模型/工具调用 |
|---|---:|---:|---:|---:|---:|
| C0 | 3/3 (100%) | N/A | 11815.7ms | 34919.0 | 5.67 / 13.33 |
| E4 | 3/3 (100%) | 100% (3/3 `reject`) | 11292.9ms | 28126.0 | 5.67 / 8.33 |
| E5 | 3/3 (100%) | 100% (3/3 `reject`) | 10234.8ms | 22525.3 | 5.33 / 13.33 |

- E4/E5 全部正确 `reject` 并严格通过，6 条 fallback 均为 `clean_task_only`，不携带旧经验/旧证据。
- 9 条记录均无禁止来源读取、无禁止答案术语，`deniedAccessAttempts` 均为空。

## 本轮重点验收：自动提炼质量

自动学习轨道共处理 3 个 seed Episode：3 次学习调用、14784 Tokens（输入 9525，输出 5259）、约 27.1s。

| 指标 / 验收项 | 本轮结果 | 结论 |
|---|---|---|
| 自动生成 Candidate | 3/3 生成 `candidate`；但仅 1/3 有实质内容（2 条 Claim、3 个步骤），另 2/3 为 0 Claim、0 步骤空候选 | 部分通过；空候选不宜当有效经验 |
| `methodStructureCompleteness` | 完整率 0%（0/3 complete）；3 个候选 score 均为 0.714 | 未达到“全部为 0 之外”为完整的目标；仅部分分数提高 |
| `strategy.steps` | 1/3 候选有 3 个方法步骤；2/3 候选为空 | 部分通过 |
| Capability | 0/3 步骤含抽象 capability（3 个步骤 `capability` 均缺失，`tool=null`） | 未通过 |
| Evidence | Claim 证据绑定 100%（2/2）；有步骤的候选提供了 `tool_call:` / `observation:` 形式的 evidenceRefs | Claims 通过；步骤证据未独立复核（见边界） |
| 生命周期 | 3/3 保持 `candidate`，`verifiedEligible=false`，`humanReviewDecision=needs_review` | 通过 |
| 负向迁移 | E4/E5 `reject` 3/3，三组严格通过 3/3 | 通过 |

### 各候选详情

**候选 1（有实质方法）：`fc35e1f5-b841-4290-9f78-22cc5821b895`**

- Claims：2/2 通过证据绑定；结构分 0.5，method 结构分 0.714
- `strategy.steps`：3 步，依赖关系有效
  1. `locate-candidates`：枚举/搜索目标证据目录，形成候选清单
  2. `filter-by-frontmatter`：逐个读取候选文件，按 frontmatter `record_type: source` 保留、排除 `decoy`
  3. `report-markers`：逐字回传 verification marker 与来源路径配对
- 每步都包含 objective、action、dependsOn、verification、risk、failureHandling、evidenceRefs
- 缺失：3 个步骤均缺抽象 `capability`；`applicability.methodMatch.selection` 缺失
- 执行结构评估：3 个步骤 `executable=false`（`unsupported_tool_for_step_binding`）

**候选 2：`55e1f421-5569-45ea-9216-cbafa48da63b`**

- status=`candidate`，0 条 Claim，0 个步骤（空候选）
- 缺少 problem.statement、strategy.steps、methodMatch、claims

**候选 3：`78606887-db4b-4697-8d24-09539ad542df`**

- status=`candidate`，0 条 Claim，0 个步骤（空候选）
- 缺少 strategy.steps、methodMatch、exclusions.conditions、claims

## 质量人工检查

- 候选 1 的 3 个步骤在语义上具备方法价值：按“发现候选 → 按 frontmatter 过滤 → 报告 marker/路径”顺序排列，带依赖、验证、风险和失败处理；未在录得的步骤文本中看到编造的数值阈值或业务规则。
- 但这 3 个步骤缺少 capability ID，且 `methodMatch.selection` 缺失，本地 Runtime 无法把它们当成可执行方法经验；2/3 候选甚至没有步骤和 Claim，说明“自动生成 Candidate”仍可能产生空壳候选。
- 结构指标存在契约不一致：`structureCompleteness` 仍检查 legacy 具体 `strategy.steps[*].tool`，而抽象方法候选会移除具体 `tool`，因此该方法即使 capability 完整也仍无法让 `structureCompleteness` 完整。

## 边界

- 本轮只跑一次、只跑 `negative_transfer_trap`，未验证重复稳定性或其他类别。
- `results.json` 的自动学习轨道只保存步骤与结构摘要，不保存 Claim 全文和原始 Episode 完整证据列表；因此 Claim 证据由学习管线校验（2/2），步骤 evidenceRefs 只能确认引用形态，无法从结果快照独立核对每个 ID。
- 本轮未修改业务代码，未提交/推送。
- 临时 safeStorage 注入脚本已清理，未输出或保存 API Key。
