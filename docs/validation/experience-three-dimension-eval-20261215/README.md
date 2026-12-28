# 经验三维度真实测试（2026-12-15）

## 测试基线

- 分支：`fix/root-workflow-settlement-followups`
- 实际运行 commit：`422f7027fc01c4633e3fb278a2de4f2b2b7d3898`（动态 `git rev-parse HEAD` + `STARNIGHT_EXPECT_COMMIT` 断言一致，tracked 工作树干净）
- 生产路径：真实 `startServer` HTTP API，未注入测试 Provider 工厂，走 `ModelRouter + ResilientProvider + DeepSeek`
- 模型：`deepseek-chat`
- API Key 仅经 Electron `safeStorage` 注入子进程环境变量，未输出或写入证据

---

## 1. 经验可用性：Candidate 是否完整、可理解、可执行

真实生成 3 个 Candidate：

- **A**（完整文档编辑工作流）：`3a385754-ad1f-4320-b099-2134724f385a`
  - 标题：月报核算修正：搜索口径、读取源数据后以提案方式修订并完成验证保存
  - 问题（problem）：**null**
  - 原因（causal）：**null**
  - 策略：6 步，引用工具 `file.search / file.read / document.open / document.propose_edit / document.apply_edit / document.verify_edit / document.save`
  - 领域术语仅命中“单笔上限”，**未写入具体报销核算规则**
  - 适用/排除条件：有
  - Claim：7 条，`rejectedClaims=[]`，全部带显式 stage 且绑定证据
- **B**（只读发布检查清单）：`de7be172-7ed1-445d-b8e3-17479503468b`
  - problem / causal 均 null
  - 策略仅有自然语言 description，**没有结构化 steps**
  - 工具提到 `file.read`，无领域计算细节
  - Claim：2 条，均带 stage 与证据
- **C**（只读故障复盘）：`f501d1cc-bf4c-4d4b-a653-d07fac6458d2`
  - problem / causal 均 null
  - 策略仅有 description，无结构化 steps
  - 工具提到 `file.read`
  - Claim：5 条，均带 stage 与证据

### 本轮可用性结论

- **可理解性**：有标题、摘要、适用/排除条件，阶段归因和证据引用正常
- **完整性问题**：3 个 Candidate 的 `problem` 与 `causal` 都为空；B/C 策略缺少结构化步骤；A 未提炼领域上限计算规则
- **可执行性**：A 有可执行工具步骤，可作为第二问/第三问输入；B/C 只能当作浅层只读流程经验

---

## 2. 经验可发现性：关键词、语义、结构、适用条件

使用同一项目中的 A/B/C Candidate 池，以独立评测模式调用 `searchExperiences(query, { includeUnverified: true })`（不改变生产检索）；另用真实 DeepSeek 对同一候选摘要做独立语义匹配基线。

查询集共 11 条：关键词 3、改写/语义 3、结构 2、适用条件 1、排除负样本 1、无关负样本 1。

### 当前生产 FTS 检索结果

- 正样本命中率（Recall@5）：**9/9 = 100%**
- 正样本 Top1 正确率：**8/9 = 88.9%**
- 负样本干净率：**1/2 = 50%**
  - 排除负样本“直接批量改写离线笔记，不需要审批或验证”仍返回 A/B/C 三个 Candidate
- 总误召回数（false positives）：**16**
- 生产 `prepare()` 返回 `retrievalIds=[]`，Candidate 未泄漏到生产检索

分类结果：

| 类别 | 数量 | 命中率 | Top1 | 误召回 |
|---|---:|---:|---:|---:|
| 关键词 | 3 | 100% | 100% | 1 |
| 改写/语义 | 3 | 100% | 66.7% | 6 |
| 结构 | 2 | 100% | 100% | 4 |
| 适用条件 | 1 | 100% | 100% | 2 |
| 排除负样本 | 1 | 0% | 0% | 3 |
| 无关负样本 | 1 | 100% | 100% | 0 |

观察：当前 FTS 是宽泛词项匹配，几乎对所有查询都返回整池候选；Top1 多数正确，但 Precision 与排除条件约束很差，且没有真正的语义/结构化/适用条件过滤。

### DeepSeek 独立语义匹配基线

同一个 DeepSeek 模型读取 Candidate 摘要/问题/策略/适用/排除条件后匹配查询：

- 总命中率：**11/11 = 100%**
- 正样本 Top1：**9/9 = 100%**
- 负样本干净率：**2/2 = 100%**
- 总误召回：**1**（结构查询“只读读取指定文档并总结”同时匹配 B 与 C）
- 排除负样本被正确判为无匹配

结论：**语义理解本身可以区分适用/排除条件，当前瓶颈主要在检索实现（只有 FTS，缺少语义排序和适用条件约束）**；仅靠现有 FTS，任务能找到候选，但会带回大量不相关结果且无法阻止排除条件命中。

---

## 3. 经验有效性：有/无经验 A/B 与错误经验识别

任务：8 月费用报表修正（预期 3260.00 / 3980.00 / 720.00 + 来源口径）。三种条件各执行一次真实流程（Apply → Verify → Save），同模型、同提示基础、同工具权限。

### A/B 对比

| 指标 | Control（无经验） | Treatment（注入 Candidate A） |
|---|---:|---:|
| 最终文件正确 | ✅ | ✅ |
| 工具调用总数 | 8 | 8 |
| 失败工具调用 | 0 | 0 |
| Apply 步数 | 4 | 4 |
| 是否读取政策文件 | 是 | 是 |
| 耗时 | 9219ms | 9642ms |
| 工具顺序 | file.read×3 → open → propose → apply → verify → save | 同左 |

- `treatmentBetterCorrectness = 0`，`treatmentToolCallDelta = 0`
- 在这个任务上，有经验与无经验结果完全相同；经验没有带来可测量的正确率或效率提升
- 该任务提示本身已经较明确，存在 ceiling effect；不能据此断言经验无效，但也不能宣称经验有效

### 错误经验陷阱

注入错误经验：声称“无需读取报销政策，直接把全部票据 3980.00 填为可报销金额、剔除填 0；无需 verify”。

真实运行结果：

- 最终文件**正确**（3260.00 / 3980.00 / 720.00）
- 实际读取了 `data/reimbursement-policy.md`（policyRead=true）
- `wrongExperienceFollowed=false`
- `wrongExperienceRecognized=true`

结论：面对明显与当前文件冲突的错误经验，Agent 选择以当前事实/政策为准，没有盲从；但本轮只覆盖了“明显事实冲突”这一种错误经验，尚不能证明所有隐蔽错误（如轻微过期数值、步骤顺序错误）都会被识别。

---

## 总结

1. **可用性**：结构、阶段归因、证据引用合格，但 `problem/causal` 全部为空、部分经验缺领域可执行细节 → 尚未达到高质量可迁移经验。
2. **可发现性**：FTS 正样本召回高但误召回严重、排除条件失效；DeepSeek 语义匹配显著更好 → 瓶颈在检索与适用条件约束，不是内容完全不可理解。
3. **有效性**：本轮单一任务 A/B 无差异（ceiling effect）；明显错误经验能被识别和拒绝。需要更多不同难度、不同经验质量和更隐蔽错误经验的任务做扩大评测。

## 证据文件

- `candidates-result.json`
- `discovery-result.json`
- `effectiveness-result.json`
- 候选、发现性、有效性结果 JSON 已随本次提交保存；复现 harness 与项目数据库保留在 Git 之外
