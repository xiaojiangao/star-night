# P2 G4 R7 专项报告 — 逻辑请求结算与隔离键

> 日期：2026-11-19
> 阶段：G4 / R7
> 授权：R7 单项有条件批准（2026-11-19，10 个用例批次）
> 状态：**R7 正式验收 PASS / CLOSED（2026-11-19）；R8 / G4.5 / G5 / G6 未授权**
> 边界：只验证 test-only Mock 行为与设计文本声明；不验证真实并发、真实进程、真实 DB 或生产 Provider。
> 正式验收：`docs/P2_G4_R7_ACCEPTANCE_RECORD.md`
> C-44 作用域：`docs/P2_G4_R7_C44_SCOPE_CLARIFICATION.md`（方案 A：固定 endpoint 键）

## 1. 结论摘要

| 项 | 结果 |
|---|---|
| C-44 逻辑请求终态结算 | PASS |
| C-45 隔离键与注册表 | PASS |
| 静态/Mock 声明收窄 | 10 项 limitations 已更新 |
| G4_DRYRUN 批次 | 10 cases / 10 receipts，`VALID`，0 errors |
| `batch_result` / `evidence_directory` fsync | true / true |
| runner 实际退出码 | 0 |
| 记录器自测 | 17/17 PASS |
| `npm test` | 622/622 |
| `test:docs` | 21/21 |
| `arch:lint` | PASS |

所有 10 项在 dry-run 中保持 `BLOCKED / NOT_VERIFIED`；未把 dry-run 算成正式 PASS。

## 2. 批次身份

```text
run_id: p2-g4_dryrun-2026-11-18T16-43-54-080Z-a19eb4
run_purpose: G4_DRYRUN
formal_acceptance: false
test_commit: 3f5d8f6a70892710104a236c2022a5d6ff014059
git_dirty: true
test_files_manifest_sha256: sha256:e7c6e073d5dc7a30f3c459cf4594df541785b72f3bd3a9db61c84bf9d790a862
design_sha256: sha256:4c63d783ea9393e01a8a0fec155ecd4adba650c17c135ac92d4caec2fa2d407e
cases: 10 / receipts: 10
receipt_root_sha256: sha256:0828f6e05ed8cc9d3caa8578dbd923c07d91a3ccd0348feda01c72d90b233ee4
environment_evidence_sha256: sha256:7a065b802bccb1a9404a676a287ec743ea3bf218dea8286605257351a09f40fd
fsync_evidence: batch_result=true, evidence_directory=true
runner_exit_code: 0
reconciliation: VALID
```

## 3. 改动文件

| 文件 | 改动 |
|---|---|
| `tests/p2-contract/harness.mjs` | `CircuitBreaker.settleRequest()`；`CircuitBreakerRegistry` 与结构化键 |
| `tests/p2-contract/contract.test.mjs` | 补强 C-44 / C-45 |
| `tests/p2-contract/case-metadata.mjs` | 更新 C-20/32/39/42/43/44/45/46/54/55 的 limitations |
| `tests/p2-contract/preflight.mjs` | 允许 `G4_DRYRUN` |
| `tests/p2-contract/verify-evidence.mjs` | 只读核算器支持 `G4_DRYRUN` |
| `tests/p2-contract/run-g4.mjs` | 新增：10 项 G4 批次编排 |
| `docs/validation/P2_G4_R7_REPORT.md` | 本报告 |
| `docs/P2_MOCK_VALIDATION_G4_R7_AUTHORIZATION_APPLICATION.md` | 写入 R7 批准与执行记录 |

未修改：R4/R5/R6 已验收实现与证据、C-52/C-53/C-56、JCS、P1/P2 冻结设计、`src/`。

## 4. C-44：逻辑请求终态结算

作用域（方案 A）：同一逻辑请求在整个重试生命周期内固定使用同一个 `provider + endpoint + protocol` 键；跨 endpoint 的显式故障转移是新的逻辑请求/新 RouteDecision，不是原请求的透明重试。因此 `settledRequests` 按单个 `CircuitBreaker` 实例维护即可。详见 `docs/P2_G4_R7_C44_SCOPE_CLARIFICATION.md`。

`settleRequest()` 只处理逻辑请求的终态结果：

```js
settleRequest({ requestId, outcome, now, generation, errorClass })
```

语义：

- 同一 `requestId` 只结算一次；
- 重复/迟到结果返回 `already_settled`；
- `generation` 不匹配返回 `generation_mismatch`，不消耗结算资格；
- 成功结算不增加失败计数；
- 失败结算增加一次失败计数；
- `auth` / `parameter(s)` / `protocol` 错误完成结算但不增加失败计数；
- 不同 `requestId` 各自结算。

已覆盖：

| 场景 | 断言 |
|---|---|
| 同一逻辑请求终态失败 + 重复提交 | 只计 1 次失败；重复返回 `already_settled` |
| 重试过程中最终成功 | 不结算失败；迟到失败返回 `already_settled` |
| 迟到/重复结果 | 不重复结算 |
| generation 不匹配 | 返回 `generation_mismatch`；后续合法 generation 可结算 |
| 认证/参数/协议错误 | `counted:false`，失败窗口不变 |
| 不同逻辑请求 | 各自计一次失败 |

“并发/迟到”仅指 test-only 模型中的顺序与迟到调用，不表述为真实线程并发或生产并发安全。

## 5. C-45：隔离键

`CircuitBreakerRegistry`：

```js
const key = JSON.stringify([provider, endpoint, protocol]);
```

要求与覆盖：

- 三个字段必须为非空字符串；
- 同一完整组合返回同一实例；
- 不同组合返回不同实例；
- 不做大小写转换或 URL 归一化；
- 同一键共享状态；
- 一个 endpoint 熔断不影响另一个；
- 新键从 `closed` 开始；
- 切回旧键只恢复旧键自己的状态；
- 分隔符碰撞（`a:b/c` vs `a/b:c`）返回不同实例；
- 大小写不同（`Local` vs `local`）返回不同实例。

## 6. 静态/Mock 声明收窄

已更新 limitations：

| 用例 | 收窄后的声明 |
|---|---|
| C-20 | 仅确认测试源码未出现网络 API 引用；不证明运行时绝对无网络 |
| C-32 | 仅确认设计文本包含责任主体；不证明 Locality 运行时职责已验证 |
| C-39 | 仅确认设计文本包含持久化位置关键词；不证明恢复机制已完整验证 |
| C-42 | 仅证明 Mock Endpoint 分类；不证明真实代理、DNS 或 Socket Peer 安全 |
| C-43 | 仅证明 Mock Endpoint 分类；不证明真实 DNS、Socket Peer 或 redirect 安全 |
| C-44 | 已用 test-only 逻辑请求终态结算验证；不证明真实 Provider 重试或生产并发安全 |
| C-45 | 已用 test-only Registry 验证键隔离；不证明真实 Provider/Endpoint 进程级隔离 |
| C-46 | 仅证明 TurnState 内存状态转换；不证明真实 SIGKILL 或重启恢复 |
| C-54 | 仅证明 TurnState 内存状态转换；不证明真实进程恢复 |
| C-55 | 仅证明 TurnState 内存状态转换；不证明真实持久化恢复 |

报告分层：

```text
static: C-20, C-32, C-39
mock:   C-42, C-43, C-44, C-45, C-46, C-54, C-55
```

状态语义：

| 状态 | 含义 |
|---|---|
| PASS | 声明层级内通过，`verification_status=VERIFIED` |
| FAIL | 声明层级内失败，保留失败证据 |
| NOT_VERIFIED | 证据不足，`result=BLOCKED` |
| DEFERRED | 明确推迟，`result=BLOCKED` |

`G4_DRYRUN` 批次本身统一为 `BLOCKED / NOT_VERIFIED`；PASS/VERIFIED 不在 dry-run 中统计。

## 7. 证据与核算

原生文件系统（WSL2 ext4）：

```text
/root/p2-evidence/p2-g4-r7-dryrun-linux-20261118T164353Z/
```

交付副本：

```text
artifacts/p2-g4-r7-dryrun-linux-20261118T164353Z/
```

目录包含：`preflight.json`、`cases.jsonl`、`recording-receipts.jsonl`、`batch-result.json`、`batch-execution.log`、`environment-evidence.json`、`test-files-manifest-start.json`、`test-files-manifest-end.json`、`evidence-reconciliation.json`、`recorder-self-test.log`、`g4-run-contract.log`、`g4-run-static.log`、`hashes.sha256`、`exit-code.txt`、`SHA256SUMS.txt`。

交付副本已按 `SHA256SUMS.txt` 逐文件复核，全部匹配。

本轮修改文件内容身份：

```text
harness.mjs            sha256:56350ef8fbc9efbd30187bd829f8c45fe6d91d4906fa78f3f420da71aa2edf5a
contract.test.mjs      sha256:f4993d1480f52cc740fb3ab34cfbcffd0e060487e0ebcbfa01a0b08831ca6c42
case-metadata.mjs      sha256:a64af7e977265b77c8d8fdc95da9f200b4350f3762e76c66008f8af109182b34
preflight.mjs          sha256:4753afea7a71cb60ad3c1e10bbb43b7931368aed5fd68d7da9ffcc41ac184b29
verify-evidence.mjs    sha256:1840811951e57b89730fc820f934d1be4cade30d69b5bc2cb5a8b63d26ac4afb
run-g4.mjs             sha256:2a3b51e1a79f5f4e4eb8c7a29ea461e29e5d6552fdedcac1173531338476b427
```

## 8. 边界与未验证项

- 只验证 test-only Mock 行为与设计文本声明；
- 不验证真实线程并发、真实 Provider 重试、真实进程或真实 DB；
- 不验证真实代理、DNS、Socket Peer、SIGKILL、SQLite/WAL；
- 不验证 R8；
- R7 PASS 不自动授权 R8、G4.5、G5 或 G6。

## 9. 复现

```bash
wsl -d Ubuntu -e bash -lc 'cd "/mnt/d/AI workspace/startnight" && node tests/p2-contract/run-g4.mjs --evidence-dir "$HOME/p2-evidence/<dir>" --purpose G4_DRYRUN'
node --no-warnings --test --test-concurrency=1 tests/p2-contract/evidence.test.mjs
npm test
npm run test:docs
npm run arch:lint
```

## 10. 一句话

**R7 的 test-only 逻辑请求终态结算与 provider+endpoint+protocol 结构化隔离键已完成：重试只结算一次、迟到结果不重复、错误分类不入窗、同键共享异键隔离；静态/Mock 声明已收窄并分层；10/10 批次 VALID、fsync 完整、退出码 0；真实并发/DB 与 R8 仍未验证。**
