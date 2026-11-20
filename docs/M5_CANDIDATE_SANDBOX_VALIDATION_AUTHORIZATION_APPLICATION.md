# M5 候选代码沙箱行为验证（L0）实现授权申请

> 日期：2026-11-20
> 状态：**PENDING / NOT AUTHORIZED**
> 本文件是授权申请，不是授权记录，也不是执行启动指令。
> 阶段输入：`docs/M5_CANDIDATE_DIFF_GENERATION_FREEZE.md`（PASS / FROZEN）
> 设计依据：`docs/M5_CANDIDATE_SANDBOX_VALIDATION_DESIGN.md`（DESIGN ONLY）
> 申请范围：S1 —— L0 临时副本 + 副本内应用候选 Diff + 定向行为测试
> 不申请：Apply、真实项目写入、L1/L2 隔离、真实 Provider 请求、UI/API、EditService / INT-F04 修改

## 0. 当前状态

| 项 | 状态 |
|---|---|
| M5 Candidate Diff Generation | PASS / FROZEN（`26ec28d`） |
| Sandbox Validation 设计 | DESIGN COMPLETE / NOT AUTHORIZED |
| 本申请（S1 / L0） | **PENDING / NOT AUTHORIZED** |
| 候选代码行为验证 | 未执行 |
| Apply / 真实项目写入 | 未实现 / 未授权 |
| 真实 Provider 请求 | 本阶段不申请 |
| UI / API 入口 | 本阶段不申请 |
| Commit / Push | 需明确指令，本申请不含 |

## 1. 申请目的与阶段能力

申请实现并运行 **L0 候选沙箱行为验证**：

> 读取一条已经保存且 `validated` 的候选 Diff 记录，校验其来源、版本、目标文件与基线哈希；创建项目临时副本；只在该副本内应用候选 Diff；执行 SBOX-TOOL-01 至 08 定向行为测试和约定回归；记录逐条结果、退出码、日志、副本清理与原项目完整性；整个过程不写原项目、不发起 Provider 请求。

阶段结束后的新增能力：对候选 Diff 产生一份可复核的“候选代码行为”证据，而不是只凭当前代码的基线测试推断候选正确。

边界说明：本申请**不包含 UI/API 入口**，原因是上一轮明确将范围限定为服务端验证链路。若批准时要求用户可在界面触发，请把 UI 入口作为附加条件写入批准记录，否则本阶段只交付内部服务 + 测试 + 仓库外证据。

## 2. 授权基线

```text
HEAD:      26ec28d64edafda3481bf2ab84fff9c833de07bc
branch:    m0a-runtime
node:      v24.14.0
git status: 授权基线时仅未跟踪 artifacts/（本申请文件除外）
```

相关代码 Git blob 基线：

```text
src/core/candidate-diff-service.js       eb174627410bbefff2f53c471e3b351e7ca7edff
src/core/candidate-diff-fixtures.js      810a83b774fc589b5a620dc7f03e27097d3c6e48
src/core/search-replace-diff.js          7dbc9c702269d7a390ed099074e08c3a7b11b948
src/core/change-proposal-service.js      9bfd8234169d6c0fa0ce8e408ca21d7a60e16c6d
src/core/tool-gateway.js                 11a17379f378e74a317d9568c145461a929afe62
src/core/impact-analysis.js              aae9786eb181303b539eec6024dda5b1dec278dc
src/core/code-relations.js               39b7455054e2eee57b550e780ff316bd962ae1e2
src/server.js                            0f28f343c4c80f42cccffc2fd9191d71c120792a
src/core/db.js                           75094f2043f31a56575406c7c5cdec6f9e01cb22
renderer/src/ChangeProposalDialog.tsx    c1e49bd192537f3df2c201495168fc8fd74575d6
tests/candidate-diff.test.mjs            d323667b0920b5ef6b30fe7b9b79f6d500c18b76
package.json                             9df0fc4e44f4395babb56aa51a4bcb976124a1ab
```

执行前必须核验 HEAD、上述 blob 与 `git status --porcelain`；任何代码变更使本授权失效，需重新申请。

本机相关测试复核（2026-11-20）：

```text
candidate-diff / search-replace-diff / change-proposal / change-proposal-ui / code-relations
首次 28/29：change-proposal-ui 因使用旧构建超时
npm run build:renderer 后重跑该用例：1/1 PASS
合计 29 项均通过
未跑全量 npm test；全量结果以冻结文档记录为准。
```

## 3. 前置条件与未决问题

### 3.1 真实候选记录当前不在本机

已核实：

```text
冻结文档引用的证据目录 C:\p2-evidence\m5_candidate_diff_real\ 不存在
本机 C:\p2-evidence\ 下没有该次候选 Diff 证据
本机项目库 .startnight/startnight.db schema_migrations 最高为 41，
不包含 change_proposals / change_proposal_candidates（迁移 52/53 未应用）
Git 中没有候选 Diff 正文或候选记录
```

因此“读取一条已保存的 validated 候选记录”这一条在当前机器上**无法直接执行**。

执行前必须由批准人二选一：

- **A（推荐）**：提供该候选记录（项目库或导出 JSON）及其 `files[].diff`、`files[].before`、`candidate version`，导入本机只读副本后执行；否则真实候选行为验证只能标 `BLOCKED`。
- **B**：本阶段只对 fixture 候选完成工具链与安全边界验证；真实候选结论标 `INCOMPLETE`，**不得**声称已对真实候选做过行为验证。

未解决 3.1 前：

- 可以执行实现、单元测试和 fixture 闭环；
- 不得开始“真实候选行为验证”，也不得用 fixture 结果冒充真实候选结果。

### 3.2 其他前置条件

- 候选必须满足：`proposal.status = reviewed`、`candidate.status = validated`、`checks.candidateDiff = pass`、`checks.static = pass`。
- 候选目标文件当前内容哈希必须与 `sha256(候选记录.files[].before)` 一致。
- 临时副本必须能完整复制测试所需文件（含 `node_modules`）。

## 4. 允许执行（实施范围）

1. 新增内部服务 `src/core/sandbox-validation-service.js`：
   - 读取候选记录并校验状态、版本、目标文件；对记录中的 `files[].diff` 与 `files[].before` 计算 SHA-256 并记录为 `diffHash` / `baseFileHash`；
   - 创建临时项目副本、应用候选 Diff、运行定向测试、记录结果与清理；
   - 不对外暴露 HTTP 路由，不修改 UI。
2. 纯提取式重构（不改变行为）：
   - 把 `candidate-diff-service.js` 中已有的副本过滤、项目快照、完整性比较逻辑提取为可复用模块；
   - `candidate-diff-service.js` 只改为引用该模块，候选生成协议、返回结构、测试断言保持不变；
   - 由现有 `tests/candidate-diff.test.mjs` 回归证明行为未变。
3. 新增定向测试文件 `tests/sandbox/sbox-tool-gateway.test.mjs`：
   - 与 `tests/*.test.mjs` 不同层级，不进入默认 `npm test` 匹配范围；
   - 由沙箱执行器显式运行，测试只断言行为契约，不读取或依赖候选的具体实现。
4. 新增 `tests/sandbox/sandbox-validation.test.mjs`：
   - 覆盖候选校验、越界拒绝、哈希不匹配、副本清理、原项目完整性判定；
   - 全部使用 fixture 候选或临时项目，不调用真实 Provider。
5. 读取本机现有项目库/候选记录（只读），不得修改原项目库。
6. 在系统临时目录创建副本；副本内允许写入、应用 Diff、执行测试。
7. 在副本内运行：
   - `node --test tests/sandbox/sbox-tool-gateway.test.mjs`；
   - 约定回归：`tool-runtime`、`tool-runtime-write`、`contracts`、`approval-service`、`agent-run-approval`、`b3-apply`、`b3-save`。
8. 记录证据到仓库外目录，并在完成后删除临时副本。
9. 若批准条件包含 UI 入口，另行实现最小只读展示；未写入批准条件则不实现。

实现过程中允许修改的文件：

```text
新增 src/core/sandbox-validation-service.js
新增 src/core/project-copy.js（若采用提取式重构）
修改 src/core/candidate-diff-service.js（仅提取引用，行为不变）
新增 tests/sandbox/sbox-tool-gateway.test.mjs
新增 tests/sandbox/sandbox-validation.test.mjs
```

不允许修改：`src/server.js`、`renderer/**`、`src/core/edit-service.js`、`src/core/db.js`、迁移、`src/core/tool-gateway.js`。

## 5. 隔离能力与限制（L0）

本阶段只实现 L0，并在结果中如实标注 `isolationLevel: "L0"`：

| 措施 | 实现要求 |
|---|---|
| 独立副本 | `mkdtemp` 创建独立临时目录，`cwd` 指向副本 |
| 排除内容 | 不复制 `.git`、`.startnight`、`.cache`、`tmp`、`.tmp`、`coverage`、`release`、`dist` |
| 复制内容 | 其余项目文件（含 `node_modules`），保证测试可执行 |
| 独立进程 | 用独立 Node 进程运行定向/回归测试，不共用父进程状态 |
| 凭据清理 | 从子进程环境移除 `*_API_KEY`、`*_TOKEN`、`*_SECRET`、`*_PASSWORD`、`STARTNIGHT_PROVIDER*`、`OLLAMA_HOST` |
| 超时 | 定向测试总超时 120s；超时记录 `timeout` |
| 进程树清理 | Windows 使用 `taskkill /PID <pid> /T /F`；其他平台杀死进程组；记录清理结果 |
| 原项目只读 | 原项目目录不参与应用 Diff，也不作为测试 `cwd` |

明确不提供（不得声称具备）：

- 不是安全沙箱；
- 不限制网络访问；
- 不限制文件系统读取（测试进程仍可访问副本外路径）；
- 不重定向 `HOME` / `USERPROFILE`；
- 测试可启动任意子进程；
- 没有 CPU / 内存 / 磁盘配额；
- 没有 OS 级（Windows Job Object / AppContainer）隔离。

特别说明：**仅凭 `cwd` 位于临时副本，不能推断文件访问被限制。** 测试代码或依赖仍可能访问副本外文件；这是 L0 的已知限制，结果中必须列出。

## 6. 副本内应用候选 Diff 的规则

1. 重新校验候选：状态、版本、`proposalId`、`allowedFiles`、文件数；按记录内容计算并核对 `diffHash` / `baseFileHash`。
2. 对每个候选文件：
   - 路径必须位于原提案范围；拒绝绝对路径、`..`、空段和符号链接越界；
   - 副本内该文件当前内容的 SHA-256 必须等于 `sha256(候选记录.files[].before)`；
   - 用候选 `diff` 对副本内容做应用（`parseUnifiedDiff`），并校验应用结果哈希等于候选 `after` 内容哈希；
   - 任一校验失败立即停止，不保留半应用状态。
3. 写入方式：副本内临时文件 + `rename` 原子替换。
4. 只修改候选声明范围内的文件；不新增、不删除其他文件。
5. 原项目目录不参与第 1–4 步的任何写入。

## 7. 定向行为测试矩阵

测试只断言契约与数据库实际状态，不预设候选实现方式。所有“拒绝”用例均需断言：

- 返回/抛出指定错误；
- `tool_calls` 中没有新增 `succeeded` 执行记录；
- 审批记录状态未被错误推进。

| 编号 | 场景 | 预期 | 必须核对的 DB 状态 |
|---|---|---|---|
| SBOX-TOOL-01 | 正确 identity / device 创建并批准审批，再执行 | 成功执行 | 恰好 1 条 `succeeded` 执行记录；审批不可再次消费（由 SBOX-04 验证） |
| SBOX-TOOL-02 | 用不匹配 identity 批准 | 拒绝（身份不匹配） | 无新增执行记录；审批仍为未批准 |
| SBOX-TOOL-03 | 用不匹配 device 批准 | 拒绝（设备不匹配） | 无新增执行记录；审批仍为未批准 |
| SBOX-TOOL-04 | 同一审批重复消费 | 第一次成功，第二次拒绝 | 恰好 1 条执行记录；审批不可再次使用 |
| SBOX-TOOL-05 | 两个独立进程/连接并发消费同一审批 | 恰好一个成功 | 恰好 1 条执行记录；无重复副作用 |
| SBOX-TOOL-06 | 过期审批消费 | 拒绝（已过期） | 无新增执行记录 |
| SBOX-TOOL-07 | 已撤销 / 已拒绝 / 状态不正确审批消费 | 拒绝 | 无新增执行记录 |
| SBOX-TOOL-08 | 原有合法审批与自动放行流程回归 | 保持成功 | `file.read` 自动放行、`file.write` 正确审批后成功，审计记录存在 |

补充要求：

- SBOX-01/04/05 必须同时验证实际副作用（如 `file.write` 的目标文件内容），不能只看返回值。
- SBOX-05 使用两个独立子进程 + 同一 SQLite 文件与屏障文件；收集两个进程的退出码和结果，不以单进程顺序调用替代并发。
- 测试使用临时项目与临时数据库，不读取真实用户项目或真实配置。
- 测试不得发起网络请求；不得读取 Provider 凭据。
- 允许的基线观察（静态阅读，未执行）：当前 `_assertBinding` 仅在双方都非空时比较身份/设备；`_consumeApproval` 消费后仍把状态写回 `approved`。因此 SBOX-04/05 在基线上预期会暴露“可重复消费”问题；实际结果必须实跑记录，不能据此预设候选通过。

## 8. 证据要求

证据放在仓库外：

```text
C:\p2-evidence\m5_candidate_sandbox\<timestamp>\
  M5_SANDBOX_PREFLIGHT.json
  M5_SANDBOX_RESULT.json
  M5_SANDBOX_REPORT.md
  logs\targeted.log
  logs\regression-<suite>.log
  SHA256SUMS.txt
```

`M5_SANDBOX_PREFLIGHT.json`：

- HEAD、代码 blob、`git status`；
- 候选 id / version / proposalId / 按 §6 规则计算的 `diffHash` / `baseFileHash`；
- 候选来源（DB 路径或导出文件）与只读校验结果；
- Node 版本、平台、`isolationLevel: "L0"`；
- 临时副本路径与副本基线哈希。

`M5_SANDBOX_RESULT.json`：沿用设计文档 §6 结构，并补充：

- `targetedTests.cases[]`：每条 SBOX 的 `status`、断言摘要、DB 状态摘要；
- `regressionTests.suites[]`：每条命令、退出码、耗时、日志路径；
- `sandbox.copyCleanup`、`sandbox.processTreeCleanup`；
- `originalIntegrity.beforeHash / afterHash / unchanged`；
- `limitations[]`：至少包含“L0 不是安全沙箱、未限制网络、未限制副本外文件访问、测试可启动子进程”。

报告不得包含任何 API Key、凭据或用户文件内容。

## 9. 明确禁止

```text
不把候选 Diff 应用到真实项目
不写入原项目任何文件
不自动 Apply
不修改 EditService / INT-F04
不修改 tool-gateway.js 生产代码
不新增 UI/API（除非批准条件明确要求）
不发起真实 Provider 请求
不读取或输出真实 API Key
不自动重试、不自动生成新候选
不把 L0 临时副本描述为完整安全沙箱
不把沙箱 PASS 当作生产安全证明
不 commit / 不 push（除非另行明确指令）
```

## 10. 停止条件

出现以下任一情况立即停止，保留失败证据，不自动修复：

1. HEAD、代码 blob、工作区与授权基线不一致；
2. 候选不存在、不是 `validated`、哈希/范围/版本不一致；
3. 候选 `baseFileHash` 与当前文件哈希不一致；
4. 副本创建失败，或副本关键文件哈希与原项目不一致；
5. 副本内应用 Diff 失败或结果哈希与候选 `after` 不一致；
6. 定向测试失败、超时或进程树无法清理；
7. 回归测试失败；
8. 原项目文件在验证期间发生变化；
9. 发现测试发起真实网络请求或读取真实凭据；
10. 发现需要修改原项目、生产代码或 UI 才能继续。

失败后不自动重试、不换候选、不生成新候选。

## 11. 验收标准

只有同时满足以下条件，真实候选验证才可判 `PASS`：

1. 候选来源、版本、哈希、范围可追溯，且满足 §3.1 的 A 条件；
2. 副本基线与原项目一致；
3. 候选 Diff 只应用在副本，应用结果与候选 `after` 一致；
4. SBOX-TOOL-01 至 08 全部通过，且 DB 状态断言通过；
5. 约定回归全部通过；
6. 原项目文件哈希前后未变化；
7. 副本与进程树清理成功；
8. 隔离层级如实记录为 L0，并列出限制；
9. 证据位于仓库外、脱敏、可复核。

判定规则：

```text
fixture 工具链通过，但真实候选不可用        → INCOMPLETE（真实候选部分）
候选不可用或哈希不一致                      → BLOCKED
任一 SBOX / 回归 / 完整性 / 清理失败         → FAIL
```

沙箱 `PASS` 只证明该候选在 L0 条件下通过指定行为测试，**不**授权 Apply，也**不**构成生产安全证明。

## 12. 授权申请

| 项 | 内容 |
|---|---|
| 申请阶段 | M5 Candidate Sandbox Validation（S1 / L0） |
| 实现内容 | 新增内部沙箱验证服务、提取式复用副本逻辑、新增 SBOX 与沙箱测试 |
| 执行内容 | 副本内应用候选 Diff + SBOX-01..08 + 约定回归 + 完整性/清理检查 |
| 真实候选来源 | ☐ A 提供候选记录与 Diff　☐ B 仅 fixture（真实候选标 INCOMPLETE） |
| 真实项目 Apply | 不授权 |
| 原项目写入 | 不授权 |
| EditService / INT-F04 | 不授权 |
| tool-gateway.js 生产修改 | 不授权 |
| UI / API | 不授权（除非批准条件明确加入） |
| 真实 Provider 请求 | 不授权 |
| L1 / L2 隔离 | 不授权 |
| 自动重试 / 新候选 | 不授权 |
| Commit / Tag / Push | 不授权 |
| 申请人 | |
| 申请日期 | 2026-11-20 |
| 批准决定 | ☐ 批准　☐ 有条件批准　☐ 拒绝 |
| 批准人 | |
| 批准日期 | |
| 条件 / 保留意见 | |

## 13. 一句话

**本申请只请求在 L0 临时副本内验证已有候选 Diff 的行为并留下证据；不写原项目、不 Apply、不改生产代码、不发起 Provider 请求。**
