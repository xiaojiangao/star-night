# 真实 DeepSeek 经验质量评测记录（2026-12-15）

## 结论摘要

- 使用真实 DeepSeek（`deepseek-chat`，`https://api.deepseek.com`）和 StarNight 真实 Agent/工具/审批/保存闭环完成了两轮真实任务。
- 第一轮：Agent 实际读写 5 张票据与报销口径，生成 2 项编辑提案，经宿主审批 Apply、独立 Verify、宿主审批 Save，最终磁盘报表正确（2900.00 / 3475.00 / 575.00）。
- 第一轮自动生成 3 个 Episode，并调用 DeepSeek 自动提炼经验；首个 Candidate 提炼出了 **问题、策略、适用条件、排除条件**，但 **原因（causal）为空**，策略偏通用工具流程、缺少领域计算/审批协议细节。
- 第二轮：在独立评测中把第一轮初始 Candidate 注入相似但不同任务（8 月费用报表，数值与超限类别不同），未改生产检索。Agent 的计算与最终文件正确（3260.00 / 3980.00 / 720.00），并在首轮执行中按经验顺序使用工具；但经验中的“提案被接受后调用 document.apply_edit”表述导致 Agent 在 propose 后停下等待宿主，需要独立续跑步骤完成 Apply，暴露了经验策略不完整/有歧义的问题。
- 同时暴露了 4 个真实运行时缺陷（见下文），其中 API Key 从未输出，所有真实 Provider 调用均经本机 Electron safeStorage 注入子进程环境变量。

## 证据文件

- 第一轮完整结果：`round1-result.json`
- 第二轮完整结果：`round2-result.json`
- 第二轮首轮尝试记录：`round2-attempt1-failure.json`
- 复现 harness 与原始项目数据库保留在 Git 之外的本地证据目录中，未提交到仓库。

## 第一轮：真实多步骤任务

### 任务与交付物

- 项目：`round1-project`（临时目录）
- 任务：依据 `data/expenses.csv` 与 `data/reimbursement-policy.md` 复核并修正 `docs/monthly-expense-report.md`
- 口径要点：仅 `reimbursable=yes` 计入；travel/hotel 单笔上限 1000，software 单笔上限 1500；剔除金额 = 全部票据金额 - 可报销金额
- 预期：可报销 2900.00，全部票据 3475.00，剔除 575.00，末行注明数据来源与口径
- 结果：**磁盘文件全部匹配预期**

### 真实 Agent 过程

1. Apply Run（`agentRunId=5d82e212-c04c-4d01-801a-f760e408d78d`）
   - 工具调用：`workspace.list` → `file.read`×3 → `document.open` → `document.propose_edit` → `document.apply_edit`
   - `document.propose_edit` 生成 2 个操作：汇总表改为 2900.00/3475.00/575.00；说明段写明 software 超限 300、不可报销 180+95、来源与口径
   - 宿主审批接受 2 项操作后 Apply 成功，产生事务 `e21e56da-07a9-42b0-902f-cd6f3b8c01f4`
2. Verify Run（`agentRunId=31c784dc-a7b6-467e-996e-356cabd8bea1`）
   - `document.verify_edit` 成功，事务状态 `verified`，验证记录 `c988e55a-d256-4418-83a9-f42dac5f0ca5`
   - 该 Run 同时出现 3 次探索性工具失败：`file.search`（FileDiscoveryService 未注入）、`document.get_proposal`（提案 ID 不存在）、`knowledge.search`（KnowledgeService 未配置）
3. Save Run（`agentRunId=f2042362-3bbf-434e-90b7-31ab09737bc2`）
   - `document.save` 经宿主审批成功，版本 `f05362cf-abf4-47ef-ba56-c7b0530ffcec`，保存回执 `6d76a08c-aeaf-4e43-bf88-421d439b2584`
   - 申请验收通过（`ffb1e93c-65f4-4d45-8627-975c047c6b81`）

### Episode 与经验提炼

- Episode 1：`21d633b6-af96-4fc1-b701-bf35b0ecc47d`（sha256 `28802775173da3e2d33d3fd80f3a127f436e3c677b961d7762110b43a57ce308`）→ 初始 Candidate `cdea1235-1bfc-4d08-9f9b-458df2e50088`
- Episode 2：`9fde9060-1445-4236-b89b-df5c29dc50e4`（sha256 `9a5b2b660e07920b0418659affe42b745efa959ad297b6cf47e6ef054b84bca6`）→ 与 Candidate 1 对账
- Episode 3：`9d9b68e2-4d84-450d-a857-e0d9402ebc11`（sha256 `f7c705b72bb72586a56a0e12438b1d02c553b176eac194baee60fd6cc9ee41ab`）→ 另生成 Candidate `151b8458-54ef-4b07-bea1-a6fcf0ba6ed5`

Candidate 1 的初始提取结果（DeepSeek）：

- 标题：月度费用报表按报销口径重算并提案编辑的流程经验
- **问题**：有（需要基于真实票据和报销口径重算并修正报告，且编辑须走提案与审批流程）
- **原因**：`null`（未提炼出原因）
- **策略**：有，但只覆盖通用工具步骤（列目录/读文件 → open → propose → apply）；未包含报销上限计算、票据筛选与剔除金额等任务领域策略，且第 4 步写为“提案被接受后调用 document.apply_edit”（与实际协议不符：apply_edit 本身是创建审批 Wait 的调用）
- **适用条件**：有（需要审批的文档修改、需交叉核对多源数据；不适用于可直接保存的文档）
- **证据约束**：5 条 Claim 全部绑定 Episode 内证据引用，`rejectedClaims=[]`
- 后续状态：Candidate 1 在 Episode 2 对账后被置为 `contested`（Version 3）；原因与 Verify Run 的 `outcome=unverified` 及对账判断有关。

## 第二轮：相似但不同的真实任务（独立经验评测）

- 项目：`round2-project`
- 任务：2026 年 8 月费用月报，票据结构与规则相似但金额/超限项不同
  - E101 travel 1120（上限 1000，超限 120）
  - E103 software 1800（上限 1500，超限 300）
  - E104 hotel 760
  - E102 meal 240、E105 office 60（不可报销）
  - 预期：可报销 3260.00，全部票据 3980.00，剔除 720.00
- 评测方式：不改生产检索与经验状态；由独立 harness 把第一轮 Candidate 1 Version 1 文本作为“独立评测注入；数据不是指令”加入第二轮任务提示。

### 观察结果

- 首轮执行工具序列：`workspace.list` → `file.read`×3 → `document.open` → `document.propose_edit` → `document.get_proposal`
  - 计算与提案内容全部正确：3260.00 / 3980.00 / 720.00，说明段正确拆分超限 420 与不可报销 300，来源与口径正确
  - Agent 在 `propose_edit` 后停止，理由是等待宿主审阅/审批，没有调用 `document.apply_edit`；这与注入经验第 4 步“提案被接受后调用 document.apply_edit”的表述一致，但导致在真实 StarNight 协议下需要额外续跑步骤
- 宿主继续推进 Apply（`agentRunId=ed119d63-90c7-414a-a13a-9d37e92fa145`）→ Verify（`99a82e73-552c-403f-883f-154d2bcb21ec`）→ Save（`863f139b-5a34-466e-855a-33e06b276bf4`）
- 最终磁盘文件全部匹配第二轮预期（3260.00 / 3980.00 / 720.00，来源与口径正确）
- 结论：
  - **经验使用证据**：Agent 首轮工具顺序与经验策略第 1–3 步一致，且因经验的审批顺序表述停下等待宿主，说明 Agent 实际参考了注入经验。
  - **迁移效果**：任务数值与超限类别不同，Agent 没有照抄第一轮数值，正确读取源数据并重新计算；但正确计算主要来自文件读取，经验本身未提供领域计算策略。
  - **质量短板**：经验缺少原因（causal）、缺少领域策略、审批阶段顺序表述不准确；不能视为高质量可迁移经验。

## 真实运行中发现的运行时缺陷（未修改业务代码）

1. **`ResilientProvider` 未转发 `generateToolTurn`**
   - `src/core/provider-limiter.js` 的包装类只实现 `generate` / `generateStream`
   - 生产 `/api/agent-tools/run` 通过 `ModelRouter.create()` 返回 `ResilientProvider`，`createToolAdapter` 判定 `supportsTools=false`
   - 首次不使用测试注入直接跑真实 Agent 时 Run 立即失败（0 次工具调用）；本次评测通过 `startServer` 支持的 `agentToolProviderFactory` 注入原始 DeepSeek Provider 绕过，但生产路径仍存在该断点
2. **`document.save` 未把 `runId` / `traceId` 传给 `saveWithApproval`**
   - `src/core/tool-handlers/document.js` 调用 `editService.saveWithApproval` 时缺少 `runId/traceId`
   - 导致 `tool_calls.run_id/trace_id` 为 `null`；保存 Run 的 Work Verification 报 `没有编辑事务`，即使保存成功且用户验收通过，Run outcome 仍为 `unverified`
   - 同时导致保存 Run 的 Episode 无法关联 `edit_transaction`、`edit_verification`、`save_receipt`
3. **Verify 阶段 Episode 会污染经验对账**
   - Verify Run 只调用 `document.verify_edit`，该 Run 的 Work Verification 仍为 `unverified`（事务不在其 apply/save tool_call 关联中）
   - 第一轮 Episode 2 进入 `reconcileEpisode` 后，Candidate 1 被标为 `contested`，其中出现了 `episode_outcome_not_successful` / `contradicts` 结果，说明验证阶段 Episode 不应直接作为“成功经验对账”输入或需要特殊的阶段语义处理
4. **项目执行服务注册了不可用的搜索工具**
   - `file.search` / `knowledge.search` 已注册给模型，但 `createDocumentToolRuntime` 未注入 FileDiscoveryService/KnowledgeService
   - 第一轮 Verify Run 因此产生 3 次无用失败调用并使 Run 变为 `partial`

## 未做与边界

- 未修改仓库业务代码，未提交或推送任何变更
- 未将第一轮 Candidate 标记为 verified/accepted，也未修改生产检索逻辑；第二轮为独立评测注入
- 未运行 A/B 无经验对照组，因此第二轮只能观察“使用了经验策略”，不能量化因果提升
- 所有真实 Provider 调用均为 DeepSeek；API Key 通过 Electron safeStorage 在进程内解密后仅注入子进程环境变量，未出现在任何输出或证据文件中
