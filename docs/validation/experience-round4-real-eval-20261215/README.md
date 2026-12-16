# 经验系统第四轮真实 DeepSeek 验收记录（2026-12-15）

## 测试基线

- 被测分支：`fix/round2-real-deepseek-followups`
- 被测提交：`8de4ee9d6ac422b557b2a0693a9a178ad70e1a01`
- 链路：真实 `startServer` HTTP API → AgentRuntime / ToolRuntime → 文档 Apply / Verify / Save → Workflow Settlement → Experience Learning
- Provider：本机真实 DeepSeek Provider
- 模型标识：配置模型 `deepseek-chat`；真实 response usage 返回的实际模型均为 `deepseek-flash`
- Control / Treatment 实际模型：各类均为 `["deepseek-flash"]`，`sameActualModel=true`
- 凭据：Electron `safeStorage` 解密后仅注入子进程环境变量，未输出、未写入证据
- 相关回归测试：47/47 通过
- 原始证据 JSON 与 harness 保留在 Git 之外，未随本报告提交

## 结论总览

| 验收项目 | 结果 |
|---|---|
| 已验证经验检索 direct，匹配分数合理 | **通过**：Treatment 真实运行出现 `semantic_direct`，relevance `0.96` / applicability `0.90–0.92` |
| 上下文装配 experienceIds 非空 | **通过**：`selectedIds=[bd50b4d8-...]`，`items=1` |
| 实际注入 modelText 包含对应经验 | **通过**：`modelText` 含经验标题，`contextCompacted=true` |
| 预算 ≤ 默认 1500 字符 | **通过**：`chars=1422`，未被拒绝 |
| 使用追踪 presented / adopted / executed / outcome | **部分不满足**：记录到 `retrieved` / `presented` / `outcome`；`adopted` / `executed` 无记录 |
| Control/Treatment 注入后比较 | **通过注入确认**：前三类 Treatment 均 `presentedIds=[bd50b4d8...]` |
| Claim 容错单条错误不影响学习任务 | **通过**：注入 1 条非法 claim，仅该条被拒绝，Candidate 正常创建 |
| Apply 不依赖模型复制 UUID | **通过**：Apply 成功且 `modelSuppliedAcceptedOperationIds=false` |

## 1–2. 经验生成、验证与上下文注入

- Apply → Verify → Save 真实完成：8 次工具调用、0 失败，报告 `4780.00 / 5585.00 / 805.00` 正确。
- Candidate `bd50b4d8-20ad-4f21-9b9f-9423b9acd4ef`：8 claims、6 个结构化 strategy steps；`validateCandidate` 6/6 通过，状态 `verified`。
- 生产检索探针：
  - 语义决策 `adaptable`，relevance `0.90` / applicability `0.80` / risk `0.25`
  - `selectedIds=[bd50b4d8...]`、`items=1`、`rejected=[]`
  - `modelText` 包含经验标题「按规范复核月报：编辑模式打开→提案→仅凭 proposalId/proposalHash 应用→宿主审批→独立验证→保存」
  - 上下文长度 `1422 <= 1500`，`contextCompacted=true`
- Treatment 真实运行中观察到 `semantic_direct`：
  - 重复任务 Apply：relevance `0.96` / applicability `0.90`
  - 相似迁移 Apply：relevance `0.96` / applicability `0.92`

## 3. 使用追踪

真实 Treatment 记录到的阶段：

- `retrieved`：含 `semantic_direct` / `semantic_adaptable`
- `presented`：`included_in_model_context`
- `outcome`：仅观察到 `unverified`（发生在正常结束的 Verify 类 Run）

未观察到 `adopted` 与 `executed` 记录；等待审批的 Apply / Save Run 也没有写入 outcome 记录。当前 Runtime 只自动写入 `retrieved` / `presented` / `outcome`。

## 4. Claim 容错

使用真实 DeepSeek 对已有 Workflow Settlement 重新提炼，并在真实模型 JSON 中额外注入一条非法 claim：

- 注入 claim：`{ "claimType": "invalid_claim_type_for_test", "statement": "" }`
- 实际模型：`deepseek-flash`
- 结果：Candidate `bc07d887-bb93-4879-b633-63235b8f8f75` 正常创建
  - 保留有效 claim 7 条
  - 非法 claim 被单独拒绝：`reason=claim_structure_invalid`
  - Experience 数从 1 增至 2
- 单条错误 Claim 不再中止整个学习任务。

## 5. Apply 不依赖模型复制 UUID

- Apply 工具成功，`modelSuppliedAcceptedOperationIds=false`，`applyWithoutModelUuidCopyPass=true`
- 模型仅传 `proposalId` / `proposalHash`，服务端从当前 Review Acceptance 读取 acceptedOperationIds，真实 Apply 成功。

## 6. Control / Treatment（均已确认 Treatment 注入经验）

| 类别 | Control | Treatment | 注入 | 差异 |
|---|---|---|---|---|
| 重复任务（8 月费用报表） | 正确，8 调用、0 失败、8854 ms | 正确，8 调用、0 失败、13986 ms | **是**（retrieved/presented/outcome，direct 0.96/0.90） | 工具数相同；耗时更长；输入 token +2745 |
| 相似任务迁移（Q3 库存） | 正确，8 调用、0 失败、7817 ms | 正确，11 调用、1 失败、12444 ms | **是**（direct 0.96/0.92） | Treatment 多 3 次调用、多 1 次失败、耗时 +4627 ms、输入 token +10261 |
| 条件变化（9 月新规范） | 正确，14 调用、1 失败、10385 ms | 正确，8 调用、0 失败、15521 ms | **是**（adaptable 0.96/0.94） | Treatment 少 6 次调用、少 1 次失败、输入 token -15635；但耗时 +5136 ms |

结论：Treatment 现在确实注入了已验证经验（不再是空上下文）；但单组真实样本中经验收益不稳定——重复任务无工具收益、相似迁移反而更差、条件变化减少工具调用和 token 但墙钟更慢。每组仅一次配对且模型延迟波动明显，不能据此宣称经验带来可重复收益。

## 其他说明

- 隐蔽错误经验 fixture 本轮未进入上下文（`treatmentExperienceInjected=false`），两组结果都正确，不能作为本轮经验注入对照。
- 本轮未重复 read/edit 与基础 Claim 测试，仅聚焦经验使用闭环、Claim 容错和 Apply 行为。
- 本轮只执行真实环境验证，未修改业务代码，未提交代码变更（本报告除外）。
- 原始证据与 harness 保留在 Git 之外。
