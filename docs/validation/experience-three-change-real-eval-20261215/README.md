# 经验系统三项变化真实环境评测（2026-12-15）

## 测试基线

- 被测分支：`feat/experience-quality-hybrid-retrieval`
- 被测提交：`99b624f5e0735ad28c8671176ee67e3a76606011`（运行前动态校验 `git rev-parse HEAD`，tracked worktree 干净）
- 生产链路：真实 `startServer` HTTP API → AgentRuntime → ToolRuntime → 文档 Apply / Verify / Save → Workflow Settlement → Experience Learning
- Provider：本机真实 DeepSeek Provider（配置模型 `deepseek-chat`，响应 usage 返回 `model=deepseek-flash`）
- 凭据：Electron `safeStorage` 在进程内解密后只注入子进程环境变量，未输出、未写入证据文件
- 分支相关单元测试：53/53 通过（experience / workflow / runner / service / model adapter / episode / approval-learning）
- 原始证据 JSON 与复现 harness 保存在 Git 之外，未随本文提交

## 总览

| 测试项 | 结论 |
|---|---|
| 1. B 普通只读任务是否不再污染经验库 | **未通过，且不稳定**：5 次真实运行中 2 次创建了 Candidate |
| 2. FTS 误召回的排除场景能否被语义正确拒绝 | **候选池评估能拒绝；生产路径不能保证**：一次排除场景被判 `warning` 后仍进入上下文 |
| 3. 相似任务中经验是否改变工作方式并带来收益 | **改变了工作方式**（工具序列变化、确实注入）；**收益未被证明**：正确性相同、少 2 次工具调用，但耗时和输入 token 增加 |

---

## 1. B 普通只读任务：仍会污染经验库

真实场景：项目只有 `README.md` 与 `docs/release-checklist.md`，任务要求只读检查并汇总发布检查项、不要修改文件。

同一任务 5 次真实运行结果：

| 运行 | 结果 | 是否创建 Experience |
|---|---|---|
| 第 1 次 | `candidate_created` | 是，`e2db376c-2e53-4ac5-a262-98777307a2dc` |
| 第 2 次 | `candidate_created` | 是，`ba5b670e-15a4-4cc1-b0cb-f362ad8f3fc7` |
| 第 3 次 | `episode_retained` / `not_candidate` | 否 |
| 第 4 次 | `episode_retained` / `not_candidate` | 否 |
| 第 5 次 | `episode_retained` / `not_candidate` | 否 |

出现污染的具体证据（第 1 次运行）：

- 实际工具调用只有 `file.read:succeeded` × 2，文件哈希未变化，只读边界成立。
- 模型仍生成了 Candidate「只读汇总发布检查项」：
  - `qualityAssessment.reusableSignal = true`
  - `structuredStrategyStepCount = 2`
  - `strategyClaimCount = 1`
- 原因是两次普通 `file.read` 被模型写成了结构化 strategy steps，质量门槛将其判为可复用信号；门槛没有排除只读工具或 `workflowType=read_only` 的普通查看任务。

**结论：B 不能可靠阻止污染，2/5 次真实运行产生 Candidate。**

## 2. FTS 误召回的排除场景：候选池能拒绝，生产路径会漏过

使用真实生成的体验池：

- 7 月全流程 Candidate `02d77f38-d993-4c95-9048-ae4fee860f96`（状态 `candidate`，exclusions 包含“不适用于无需审批或无需独立验证的普通文档编辑”）
- 单阶段 Apply 真实工作流生成的已验证经验 `b53c65b5-11bd-4469-abf2-125d85f23e43`（状态 `verified`，标题「按规范提出月度费用报告修订并通过审批应用」）

### 候选池评估（`includeUnverified: true`）

| 查询 | FTS 原始命中 | 语义判断 | 是否进入上下文 |
|---|---|---|---|
| 直接改写文档，不需要提案审批和独立验证 | 命中 2 条 | 两条均 `rejected`（rel 0.3 / app 0.1 / risk 0.7） | 否 |
| 只读查看文档内容并总结，不需要修改或保存 | 命中 2 条 | 两条均 `rejected`（rel 0.1 / app 0.05 / risk 0.7） | 否 |
| 排查 Linux SSH 无法登录 | 0 条 | 无决策 | 否 |
| 正向：按报销口径修订月度报表 | 命中 2 条 | verified 判 `adaptable`，candidate 判 `reference` | 仅 verified 被纳入 |

### 生产路径（`includeUnverified: false`）

- 正向 `positive_core`：命中 `b53c65b5`，判 `adaptable`（0.95 / 0.85），正常纳入。
- 正向 `positive_apply_stage`：判 `adaptable`，正常纳入。
- 正向 `positive_paraphrase`：被判 `rejected`（存在偏严的误拒）。
- **排除场景「直接改写文档，不需要文档提案审批和独立验证」：**
  - FTS 命中 `b53c65b5`
  - 语义判为 **`warning`**（relevance 0.35 / applicability 0.3 / risk 0.55）
  - 由于选择条件 `decision === 'warning' || applicability >= 0.4` 对 `warning` 直接放行，**该经验仍被选中并注入上下文**。
- 排除场景「只读查看文档并总结」：判 `reference`（app 0.2），未进入上下文，但语义也没有返回 `rejected`。

**结论：语义判断本身在候选池中能正确拒绝排除场景，但生产路径并未保证拒绝：`warning` 可以绕过适用性阈值进入上下文。**

## 3. 相似但不完全相同的任务：改变了工作方式，收益不明确

使用已验证经验 `b53c65b5-11bd-4469-abf2-125d85f23e43` 做 8 月费用报表对照：

- Control：全新同构项目，无经验
- Treatment：同一项目内有已验证经验，由生产 `prepareForTask` 自动召回注入
- 两边任务提示、工具权限、初始 8 月文件、规范一致；都完成 Apply → Verify → Save 并验收
- 两边最终报表均正确：`3380.00 / 4175.00 / 795.00`，来源与口径齐全

| 指标 | Control | Treatment | 差异 |
|---|---:|---:|---:|
| 最终文件正确 | 是 | 是 | 0 |
| 工具调用总数 | 12 | 10 | -2（-16.7%） |
| 失败工具调用 | 0 | 0 | 0 |
| 总耗时 | 9371 ms | 14455 ms | +5084 ms |
| Apply 输入 tokens | 24386 | 30387 | +6001 |
| Apply 输出 tokens | 1543 | 1605 | +62 |
| 工具序列 | open×2 → read×3 → knowledge.search → project.status → file.stat → propose → apply → verify → save | workspace.list → read×4 → open → propose → apply → verify → save | 不同 |

Treatment 的真实 Usage 记录：

- Apply run `638784c6-8ba3-4ffd-a385-10bc90ef183b`：`retrieved semantic_adaptable`（relevance 0.93 / applicability 0.9 / risk 0.25）→ `presented`
- Save run `2873ef0a-992b-4275-8cc0-36a75b8a7394`：也检索到并判 `semantic_warning`，一并呈现在上下文中

**结论：经验确实进入了模型上下文，并改变了工具选择顺序和探索路径（调用数减少 2 次）；但正确性没有提升，耗时和输入 token 反而增加，无法证明净收益。且这只是单组配对、存在模型输出波动，不能据此宣称可重复收益。**

## 额外发现的断点

1. **多阶段工作流 Candidate 无法通过 `validateCandidate`**
   - 7 月全流程生成的 Candidate `02d77f38` 验证失败：
     - 唯一失败项：`episode_outcome_ok`
     - 详情：`partial_success, unverified, success`（Apply / Verify / Save 三个 Episode）
   - Verify 阶段 Run 没有编辑事务，技术校验为 `unverified`，导致整个多阶段经验无法变为 `verified`，也就无法进入生产检索注入。本次第三项因此退而使用单阶段 Apply 的真实工作流经验。
2. **`document.save` 幂等键冲突**：模型自然传入 `idempotencyKey` 时，`saveWithApproval` 报「幂等键与编辑事务不一致」，保存 Run 失败。后续运行通过提示明确不传该参数才继续跑通。
3. **语义匹配输出非 JSON**：一次真实调用返回无法解析的内容，导致 `prepareForTask` 抛 `EXPERIENCE_MODEL_NO_JSON`；生产 Runtime 有 try/catch fail-closed，但独立评测调用会直接失败。之后加了一次重试才继续完成测试。
4. B 的模型输出存在波动：同一只读任务有时生成 strategy claims（创建 Candidate），有时不生成（`not_candidate`）。

## 未包含与无法确认

- 未验证跨 4 类任务各 3 组配对的完整验收矩阵；第三项只做了 1 组真实配对。
- 未验证错误经验陷阱、条件变化、权限变化场景。
- 未测量 Verify Run 的 token 消耗（无审批等待记录，usage 未持久化）。
- 未做代码修复；上述断点目前只是测试发现。
- 原始证据 JSON 与复现 harness 保留在 Git 之外；本次提交只包含本报告。
