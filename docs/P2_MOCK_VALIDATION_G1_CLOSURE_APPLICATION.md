# P2 G1 最小收口申请

> 日期：2026-11-18
> 状态：**已完成；G1 正式验收 PASS / CLOSED（2026-11-18）；G1_SUPPLEMENT VALID；不再需要 G1 整改。**
> 依据：`docs/P2_MOCK_VALIDATION_G1_AUTHORIZATION_APPLICATION.md` G1 复核结论（2026-11-18）
> 范围：只处理 R1 环境证据、R2 写入状态一致性；不进入 G2。

## 1. 目的

G1 当前暂不验收。已确认两个缺口：

1. R1 环境字段只是环境变量声明，不能证明实际隔离/清理；
2. R2 在 `writeSync` 成功、`fsyncSync` 失败时，可能在 `cases.jsonl` 留下 `recording_status=PASS` 的未确认记录。

本申请只定义这两个缺口的最小修复和一次补充批次，不重跑 56 项，不扩大 P2 范围。

### 1.1 `G1_SUPPLEMENT` 身份语义

`G1_SUPPLEMENT` 不是只在 preflight 中新增的枚举值，必须同时进入 G1 授权记录和证据状态机定义：

| 项 | 规定 |
|---|---|
| 用途 | 只验证 R1 环境证据和 R2 两阶段落盘 |
| `run_purpose` | `G1_SUPPLEMENT` |
| `formal_acceptance` | 固定 `false` |
| 是否正式验收 | 否 |
| 是否可统计为 56 项 PASS | 否 |
| 是否可替代旧 G1_DRYRUN | 否 |
| 是否可自动转为正式批次 | 否 |
| 结果用途 | 只提供 G1 收口证据，由独立复核者决定 G1 是否验收 |
| 与旧批次关系 | 新 `run_id`、新证据目录；旧批次只读 |

`G1_SUPPLEMENT` 的 case、receipt、错误诊断都必须绑定同一组身份字段：

```text
run_id
run_purpose = G1_SUPPLEMENT
test_commit
test_files_manifest_sha256
```

不得把补充批次的结果写回旧批次，也不得把旧批次环境证据嫁接到补充批次。

### 1.2 有效证据必须联合判定

补充批次的有效证据不能由文件内容单独证明，也不能由写入函数自己宣布成功。最终必须同时满足：

```text
执行层结果 = 成功（进程退出 0，无 batch_failure，无 receipt_fsync 失败）
核算器结果 = VALID（case/receipt/batch-complete 全部匹配）
```

任一方缺失或不一致：

- 核算器返回 `INDETERMINATE` 或 `INVALID`；
- 该批次不得计入有效证据；
- 不得因为 `cases.jsonl` 或 `recording-receipts.jsonl` 当前可读，就反推执行成功。

`recording-errors.jsonl` 只是诊断信息，不是失败或成功的唯一权威；它自身也可能写入/fsync 失败。

## 2. 不做什么

- 不修改旧批次 `p2-g1_dryrun-2026-11-18T03-19-57-006Z-e15f96`；
- 不补写旧批次环境；
- 不重跑 56 项；
- 不修改 JCS、Probe、CAS、Mock Transaction；
- 不修改 `src/`、生产 Provider、P1/P2 冻结设计；
- 不进入 G2；
- 不提交、不打 tag、不推送。

## 3. R1 环境证据修复

### 3.1 新的字段语义

`preflight.environment` 改为记录实际执行证据，而不是环境变量声明：

| 字段 | 含义 |
|---|---|
| `isolation_command` | 实际启动隔离的命令；未使用则为 `null` |
| `isolation_status` | `verified` / `unverified` / `not_used` |
| `isolation_evidence` | 可核对证据：netns link/inode、`ip link` 输出、退出码等 |
| `env_clean_command` | 实际环境清理命令；未使用则为 `null` |
| `env_clean_status` | `verified` / `unverified` / `not_used` |
| `env_clean_evidence` | 可核对证据：清理后环境键清单、环境摘要、退出码等 |

### 3.2 判定规则

- `verified` 必须由可复核事实产生，不能由环境变量直接指定；
- 未使用隔离：`isolation_status=not_used`，`isolation_command=null`，不得声称隔离；
- 使用但未取证：`isolation_status=unverified`，不得声称隔离；
- 有实际命令和可核对证据：`isolation_status=verified`；
- 环境清理同理；
- `not_used` 是事实状态，不是验证失败；但如果 G1 验收标准要求隔离/清理，则 `not_used` 不能满足门禁；
- `verified` 只表示本次记录的检查项通过，不代表整个操作系统环境绝对隔离；
- `env_clean_evidence` 只记录环境变量键名清单、键列表摘要和检查结果；不得记录变量值、凭据或秘密。

### 3.3 证据示例

```text
isolation_command: unshare -Urn /path/to/node ...
isolation_status: verified
isolation_evidence:
  self_netns: net:[402653xxxx]
  init_netns: net:[4026531840]
  netns_differs: true
  ip_link: "1: lo: <LOOPBACK,UP> ..."
  exit_code: 0

env_clean_command: env -i PATH=... HOME=/tmp TMPDIR=/tmp ...
env_clean_status: verified
env_clean_evidence:
  env_keys: [HOME, PATH, TMPDIR, P2_PREFLIGHT, ...]
  env_keys_sha256: sha256:...
  unexpected_keys: []
  exit_code: 0
```

具体采集方式由 G1 补充批次授权确定；本条只要求“记录实际证据”，不要求特定命令格式。

### 3.4 环境证据必须对应实际测试进程

环境证据必须绑定到真正执行测试的进程，而不是启动器或 preflight 自身：

- `isolation_evidence` 必须证明执行测试的进程处于所声明的网络命名空间；
- 不能只证明某个检查命令曾经运行过；
- `env_clean_evidence` 必须来自实际执行测试的子进程环境，而不是启动器环境；
- 如果启动器、preflight、测试进程处于不同环境，必须分别记录：
  - `launcher_environment`
  - `preflight_environment`
  - `test_process_environment`
- 必须明确 `execution_environment` 指向实际测试进程；
- 环境检查结果不得跨启动或跨 `run_id` 复用；
- 补充批次结束时重新计算测试文件 manifest，与 preflight 的 `test_files_manifest_sha256` 比较；如果执行期间测试文件发生变化，批次失败。

建议记录：

```text
test_process.pid
test_process.parent_pid
test_process.netns_link
test_process.netns_inode
test_process.env_keys
test_process.env_keys_sha256
test_process.manifest_at_start
test_process.manifest_at_end
manifest_unchanged
```

## 4. R2 写入状态一致性修复

### 4.1 目标语义

`recording_status=PASS` 只能在以下步骤全部成功后出现：

```text
构造记录
  ↓
追加 case 记录（初始状态 PENDING）
  ↓
fsync case 记录
  ↓
追加 recording receipt（PASS）
  ↓
fsync receipt
  ↓
case 计入有效证据
```

### 4.2 建议的两阶段协议

1. `cases.jsonl` 写入记录时，`recording_status` 为 `PENDING`；
2. `fsync` 成功后，向 `recording-receipts.jsonl` 追加：
   - `case_id`
   - `run_id`
   - `run_purpose`
   - `test_commit`
   - `test_files_manifest_sha256`
   - `recording_status: PASS`
   - `persisted_at`
   - `evidence_paths`
3. receipt 再 `fsync`；
4. 只有 receipt 成功，才把 `case_id` 加入进程内已记录集合；
5. 最终报告只把“恰好一条 PENDING case 记录 + 恰好一条匹配 PASS receipt”计为有效证据；
6. 缺少 receipt、重复 receipt、case 与 receipt 不匹配，均使批次无效；
7. 有效证据必须同时满足：
   - case 与 receipt 的 `run_id`、`run_purpose`、`test_commit`、`test_files_manifest_sha256` 一致；
   - case 与 receipt 的 `case_id` 一致；
   - receipt 唯一；
   - receipt 只确认已经成功落盘的 PENDING case；
   - case 不是 `PENDING` 以外的终态，或 receipt 不是 `PASS`，均不计入有效。

### 4.3 失败处理

- `writeSync` 失败：无完整 case 记录；批次失败；
- `writeSync` 成功、`fsyncSync` 失败：case 记录保持 `PENDING`；批次失败；不得出现 PASS receipt；
- case 写入/fsync 成功、receipt 写入失败：case 保持 `PENDING`；批次失败；
- receipt 写入成功、receipt `fsync` 失败：即使文件中出现 PASS receipt，也**不能**认定该 case 有效；批次失败，最终核算排除该 receipt；
- 不能因为 receipt 文件当前可读，就把持久化失败改判为成功；
- 失败诊断写入独立的 `recording-errors.jsonl`，字段包含：
  - `kind: recording_error`
  - `case_id`
  - `run_id`
  - `run_purpose`
  - `test_commit`
  - `test_files_manifest_sha256`
  - `recording_attempt: FAILED`
  - `failure_class`: 按实际原因分类
  - `failure_stage`: `case_write` / `case_fsync` / `receipt_write` / `receipt_fsync` / `open` / `mkdir`
  - `failure_reason`: 具体错误摘要
  - `error`
  - `timestamp`
- 诊断记录不是完整 case 记录，不得包含伪造的 `result` 或 `verification_status`。
- `failure_class` 不得固定写成 `环境限制`；按实际原因分类：

| 实际情况 | `failure_class` |
|---|---|
| 磁盘空间不足、文件系统只读 | `环境限制` |
| 记录器错误地关闭文件句柄 | `测试缺陷` |
| receipt 字段构造错误 | `测试缺陷` |
| 文件权限不符合预期 | `环境限制` 或 `配置错误`，按取证结果 |
| 无法确认失败原因 | `未执行` / `待调查` |

无法确定原因时保留 `待调查`，不得为了字段完整而伪造分类。

### 4.4 必须新增的故障注入自测

1. `writeSync` 直接失败：无 case 行，批次失败；
2. `writeSync` 成功、`fsyncSync` 失败：case 行为 `PENDING`，无 PASS receipt，批次失败；
3. case 写入/fsync 成功、receipt 写入失败：case 为 `PENDING`，批次失败；
4. case 写入/fsync 成功、receipt 写入成功、receipt `fsync` 失败：case 为 `PENDING`，即使文件中有 PASS receipt，批次失败且该 receipt 不计入有效证据；
5. case 与 receipt 都成功：最终证据有效；
6. 重复 receipt：批次无效；
7. case 与 receipt 的 `case_id` / `run_id` / `run_purpose` / `test_commit` / `test_files_manifest_sha256` 任一不匹配：批次无效；
8. 孤立 receipt、PENDING 无 receipt、无 PENDING 的 receipt：批次无效；
9. `receipt_fsync` 失败后，执行进程必须立即把整个批次标记为失败，停止产生有效证据，并返回非 0；
10. `receipt_fsync` 失败后，不得写入 `batch-complete` 成功标记；
11. 即使 PASS receipt 文件内容可读，核算器也不得据此推定成功。

故障注入必须证明命中了对应阶段，不得提前在 `mkdir`/`open` 阶段失败而误判：

- 对 `writeSync` 注入失败时，确认已经通过 `openSync`；
- 对 `fsyncSync` 注入失败时，确认 `writeSync` 已成功；
- 对 receipt 写入/fsync 注入失败时，确认 case 已落盘且 case fsync 已成功；
- 自测日志必须记录实际命中的阶段（`stage`）。

### 4.5 跨进程核算与 batch-complete

只读核算器不能只靠“文件里有一条 PASS receipt”判断成功。补充批次必须额外生成一个**批次完成标记**，且只有在所有 case 和 receipt 都成功写入并 fsync 后才允许生成。

建议文件：

```text
batch-result.json
```

字段至少包含：

```text
run_id
run_purpose
formal_acceptance
test_commit
test_files_manifest_sha256
execution_status: SUCCESS | FAILED
receipt_count
case_count
receipt_root_sha256
completed_at
fsync_evidence
```

生成规则：

1. 所有 case 写入并 fsync 成功；
2. 所有 receipt 写入并 fsync 成功；
3. 计算 receipt 数、case 数和 receipt 根哈希；
4. 写入 `batch-result.json`；
5. `batch-result.json` 自身 fsync；
6. 只有 `batch-result.json` 成功，执行进程才返回 0。

失败规则：

- 任一 `case_write` / `case_fsync` / `receipt_write` / `receipt_fsync` 失败：执行进程立即把批次标记为失败，返回非 0，不写 `batch-result.json`；
- `batch-result.json` 写入/fsync 失败：批次失败，返回非 0；
- 即使 `recording-receipts.jsonl` 中留有 PASS receipt，只要没有成功的 `batch-result.json` 或执行进程非 0，该批次不得计入有效证据；
- `recording-errors.jsonl` 只是诊断，不是失败/成功的唯一证明；它自身写入失败不影响“批次失败”这一执行层结果。

### 4.6 只读核算器

新增只读核算步骤（例如 `verify-evidence.mjs`），不得由写入函数自己宣布成功。核算器至少检查：

- case 与 receipt 一一匹配；
- 重复 case / 重复 receipt；
- 孤立 receipt；
- PENDING 无 receipt；
- receipt 无对应 case；
- `run_id`、`run_purpose`、`test_commit`、`test_files_manifest_sha256` 不一致；
- receipt 是否标记为持久化失败/不可确认；
- `batch-result.json` 是否存在且 `execution_status=SUCCESS`；
- `batch-result.json` 的 case/receipt 数量与文件实际数量一致；
- `receipt_root_sha256` 与 receipt 重算结果一致；
- 有效证据总数。

核算器输出状态：

| 状态 | 含义 |
|---|---|
| `VALID` | 执行层成功 + case/receipt/batch-result 全部匹配 |
| `INVALID` | 明确不一致、重复、孤立、缺失或身份不匹配 |
| `INDETERMINATE` | 缺少可信执行结果、缺少 batch-result、或无法判断 fsync 是否成功 |

核算器只读，不写 `cases.jsonl`、不修 receipt、不改变批次状态。最终报告必须同时引用：

- 执行层结果（进程退出码、stderr、batch-result）；
- 核算器结果。

只有二者联合为成功，才能计入有效证据。只检查文件配对关系不足以判定成功。

## 5. 补充批次

### 5.1 批次身份

- 新 `run_id`；
- `run_purpose=G1_SUPPLEMENT`；
- `formal_acceptance=false`；
- 新证据目录；
- 旧批次保持只读；
- 每条 case、receipt、错误记录都绑定 `run_id`、`run_purpose`、`test_commit`、`test_files_manifest_sha256`；
- `G1_SUPPLEMENT` 结果不得自动转为正式验收批次。

### 5.2 执行范围

只执行：

1. 新 preflight（记录实际隔离/清理证据，绑定实际测试进程）；
2. 记录器自测，包括 §4.4 的故障注入；
3. 少量受控记录样本（建议 3 条：PASS、FAIL、重复 ID 拒绝），用于在实际环境下验证两阶段写入；
4. 批次结束时重新计算测试文件 manifest，与 preflight 比较；
5. 只读核算器检查 case/receipt/batch-result 一致性；
6. 生成 G1 补充报告。

不重跑 56 项 P2-C 用例。

### 5.3 预期证据

```text
<external-evidence-root>/p2-g1-supplement-<utc>/
  preflight.json
  cases.jsonl
  recording-receipts.jsonl
  recording-errors.jsonl        （如有，仅诊断）
  batch-result.json             （仅成功批次生成）
  batch-execution.log           （退出码、stderr、失败阶段）
  recorder-self-test.log
  environment-evidence.txt
  test-files-manifest-start.json
  test-files-manifest-end.json
  evidence-reconciliation.json  （只读核算器输出）
  G1_SUPPLEMENT_REPORT.md
  SHA256SUMS.txt
```

最终报告必须同时包含执行层结果和核算器结果；只有 `execution_status=SUCCESS` 且核算器为 `VALID` 才计入有效证据。

每条 case/receipt/error 记录都包含：

```text
run_id
run_purpose
test_commit
test_files_manifest_sha256
```

## 6. 验收标准

1. 新批次 `run_id` 唯一，旧批次未修改；
2. `run_purpose=G1_SUPPLEMENT`、`formal_acceptance=false`，结果不得自动转为正式验收；
3. `isolation_status` 和 `env_clean_status` 只能是 `verified` / `not_used`；若是 `unverified`，不得签 G1；
4. 如果 G1 验收要求隔离/清理，`not_used` 不能满足门禁；
5. 环境中记录实际命令和可核对证据，不是单纯环境变量声明；
6. 环境证据必须绑定实际测试进程；启动器、preflight、测试进程环境不同时，分别记录并明确 `execution_environment`；
7. 不得跨启动或跨 `run_id` 复用环境检查结果；
8. 批次结束时重算测试文件 manifest，与 preflight 的 `test_files_manifest_sha256` 一致；变化则批次失败；
9. `verified` 只表示本次检查项通过，报告不得声称整个 OS 环境绝对隔离；
10. `env_clean_evidence` 只记录键名/摘要，不记录变量值、凭据或秘密；
11. `recording_status=PASS` 只出现在 receipt；
12. `writeSync` 成功、`fsyncSync` 失败时，case 行为 `PENDING`，无 PASS receipt；
13. receipt 写入成功、receipt `fsync` 失败时，即使文件中有 PASS receipt，也判批次失败且不计入有效证据；
14. `receipt_fsync` 失败后，执行进程立即把批次标记为失败、返回非 0，且不写 `batch-result.json`；
15. `batch-result.json` 只能在全量 case/receipt fsync 成功后生成；缺失时核算器为 `INDETERMINATE`；
16. 失败诊断标记 `recording_attempt=FAILED`，记录 `failure_stage` 和按实际原因分类的 `failure_class`，不冒充完整 case 记录；
17. 每条 case、receipt、错误记录都绑定同一 `run_id`、`run_purpose`、`test_commit`、`test_files_manifest_sha256`；
18. 只读核算器确认 case/receipt/batch-result 一一匹配；重复、孤立、PENDING 无 receipt、身份不一致均使批次无效；
19. 最终报告必须同时引用执行层结果（退出码、stderr、batch-result）和核算器结果；只有 `execution_status=SUCCESS` 且核算器 `VALID` 才计入有效证据；
20. 不能仅凭 `cases.jsonl`、`recording-receipts.jsonl` 或 `recording-errors.jsonl` 当前可读，就反推批次成功；
21. 新批次报告明确：补充批次只证明新批次环境与记录器行为，不改变旧批次；
22. 不进入 G2，不重跑 56 项，不修改生产代码/冻结设计。

## 7. 授权申请

| 项 | 内容 |
|---|---|
| 申请阶段 | G1 补充 |
| `run_purpose` | `G1_SUPPLEMENT` |
| `formal_acceptance` | `false` |
| 申请范围 | R1 环境证据；R2 两阶段写入、故障注入自测、只读核算器 |
| 是否修改测试 | 是，仅 test-only |
| 是否重跑 56 项 | 否 |
| 是否修改旧批次 | 否 |
| 是否可转为正式验收 | 否 |
| 是否提交/tag/push | 否 |
| 是否进入 G2 | 否 |
| 申请人 | |
| 申请日期 | |
| 批准决定 | ☐ 批准　☐ 有条件批准　☐ 不批准 |
| 批准人 | |
| 批准日期 | |
| 条件/保留意见 | |

补充完成后可批准的有限工作：

- 修改 `tests/p2-contract/` 内的测试与记录器；
- 增加 R1 环境证据采集；
- 实现 R2 两阶段记录；
- 增加故障注入自测；
- 增加只读证据核算器；
- 执行一次 `G1_SUPPLEMENT`；
- 生成补充报告和证据包。

仍然不授权：

- 重跑原 56 项；
- 修改 P1/P2 冻结设计；
- 修改生产代码；
- 实现 JCS、Probe、CAS、Mock Transaction 整改；
- 进入 G2；
- Git commit、tag、push；
- 连接 Ollama、DeepSeek 或真实网络 Provider。

当前授权结论：

- G1：**正式验收 PASS / CLOSED（2026-11-18）**；
- 本收口申请：已完成，不再需要整改；
- 补充批次：已执行，`VALID`；
- G2、JCS、Probe、CAS、Mock Transaction：未授权；
- P1/P2 冻结设计、生产代码：保持不变；
- commit / tag / push：未执行。

未获得书面批准前：

- 不修改 `tests/p2-contract/`；
- 不创建补充 preflight；
- 不运行补充批次；
- 不提交、不打 tag、不推送。
