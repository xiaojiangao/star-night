# P2 G4 R7 正式验收记录

> 日期：2026-11-19
> 阶段：G4 / R7 — 逻辑请求结算、隔离键与声明收窄
> 决定：**R7 PASS / CLOSED**
> 适用范围：仅限 test-only Mock 行为、静态声明收窄与 G4_DRYRUN 证据结构
> 依据：
> - `docs/P2_MOCK_VALIDATION_G4_R7_AUTHORIZATION_APPLICATION.md`
> - `docs/validation/P2_G4_R7_REPORT.md`
> - `docs/P2_G4_R7_C44_SCOPE_CLARIFICATION.md`
> - G4_DRYRUN 批次报告与哈希记录

## 1. 验收结论

| 验收项 | 结论 |
|---|---|
| C-44 逻辑请求结算 | PASS |
| C-45 CircuitBreakerRegistry 隔离键 | PASS |
| 静态 / Mock 声明收窄 | PASS |
| G4_DRYRUN 10 项批次证据 | PASS |
| 记录器自测 | 17/17 PASS |
| 全量测试 | 622/622 PASS |
| 文档测试 | 21/21 PASS |
| 架构检查 | PASS |

**R7 正式结论：PASS / CLOSED（2026-11-19）。**

## 2. C-44 契约补充

R7 采用 **方案 A**：

```text
同一逻辑请求在整个重试生命周期内固定使用同一个
provider + endpoint + protocol 键；请求不得在重试过程中切换该键。
```

因此：

- `settledRequests` 按单个 `CircuitBreaker` 实例维护，满足同一逻辑请求只结算一次；
- 不需要 Registry 级全局结算账本；
- 不需要修改 R7 实现或补跑测试；
- 跨 endpoint 的显式故障转移是新的逻辑请求/新 RouteDecision，不是原请求的透明重试，不共享原结算身份。

本补充已记录在：

```text
docs/P2_G4_R7_C44_SCOPE_CLARIFICATION.md
```

## 3. C-44 验收点

| 验收点 | 结果 |
|---|---|
| 同一逻辑请求终态只结算一次 | PASS |
| 重试中间失败不提前结算 | PASS |
| 最终成功不被迟到失败覆盖 | PASS |
| generation 不匹配不消耗结算资格 | PASS |
| auth / parameter / protocol 错误可结算但不计入失败窗口 | PASS |
| 不同逻辑请求独立结算 | PASS |
| 重试期间 CircuitBreaker 键固定 | PASS（方案 A） |

C-44 结论仅限 test-only Mock 模型与固定键的请求生命周期，不证明真实并发、跨进程结算或生产持久化幂等。

## 4. C-45 验收点

| 验收点 | 结果 |
|---|---|
| 三字段非空字符串校验 | PASS |
| 同键返回同一实例 | PASS |
| 不同键返回不同实例 | PASS |
| 同键共享状态 | PASS |
| 不同键完全隔离 | PASS |
| 一个 endpoint 熔断不影响另一个 | PASS |
| 新键从 closed 开始 | PASS |
| 切回旧键恢复自己的状态 | PASS |
| 冒号拼接碰撞 | PASS |
| 大小写不归一化 | PASS |

结构化键为：

```js
JSON.stringify([provider, endpoint, protocol])
```

## 5. 静态 / Mock 声明收窄

| 层级 | 用例 |
|---|---|
| static | C-20、C-32、C-39 |
| mock | C-42、C-43、C-44、C-45、C-46、C-54、C-55 |

10 项 limitations 已收窄；没有把源码扫描、设计文本或内存状态机夸大为真实运行时安全和恢复验证。

## 6. G4_DRYRUN 批次

```text
run_id: p2-g4_dryrun-2026-11-18T16-43-54-080Z-a19eb4
run_purpose: G4_DRYRUN
formal_acceptance: false
test_commit: 3f5d8f6a70892710104a236c2022a5d6ff014059
git_dirty: true
test_files_manifest_sha256: sha256:e7c6e073d5dc7a30f3c459cf4594df541785b72f3bd3a9db61c84bf9d790a862
design_sha256: sha256:4c63d783ea9393e01a8a0fec155ecd4adba650c17c135ac92d4caec2fa2d407e
cases: 10
receipts: 10
receipt_root_sha256: sha256:0828f6e05ed8cc9d3caa8578dbd923c07d91a3ccd0348feda01c72d90b233ee4
environment_evidence_sha256: sha256:7a065b802bccb1a9404a676a287ec743ea3bf218dea8286605257351a09f40fd
fsync: batch_result=true, evidence_directory=true
runner_exit_code: 0
reconciliation: VALID
```

10 项批次语义：

```text
observed_test_outcome: PASS
result: BLOCKED
verification_status: NOT_VERIFIED
formal_acceptance: false
```

这表示测试行为符合预期、证据批次有效，但没有把 Mock/静态验证冒充为 P2-C 正式验证。

## 7. 证据位置

原生文件系统（原机器 WSL2）：

```text
/root/p2-evidence/p2-g4-r7-dryrun-linux-20261118T164353Z/
```

交付副本（原机器 Windows）：

```text
artifacts/p2-g4-r7-dryrun-linux-20261118T164353Z/
```

说明：本次验收依据 R7 报告与批次哈希记录；原始证据未随 Git 传输到当前机器，未在当前机器重新计算原生目录哈希。

## 8. 明确不声称

R7 PASS 不表示：

- 原 56 项 P2-C 已正式通过；
- 真实 Provider 重试、真实并发、跨进程结算已验证；
- 真实 SQLite/WAL、SIGKILL、持久化幂等已验证；
- C-52/C-53/C-56 或 R4–R6 已重新打开；
- R8、G4.5、G5、G6 已授权；
- 生产 Provider/Adapter/ModelRouter 已实现。

## 9. 门禁状态

| 工作项 | 状态 |
|---|---|
| G1 | PASS / CLOSED |
| G2 | PASS / CLOSED |
| R4 | PASS / CLOSED |
| R5 | PASS / CLOSED |
| R6 | PASS / CLOSED |
| R7 | **PASS / CLOSED** |
| R8 | 未授权 |
| G3 整体 | 未申请整体验收 |
| G4 整体 | R7 已关闭；其余 G4 门禁未授权 |
| G4.5 / G5 / G6 | 未授权 |
| 真实 Provider | 未授权 |

## 10. 验收签署

| 项 | 内容 |
|---|---|
| 验收阶段 | G4 / R7 |
| 验收结论 | PASS / CLOSED |
| 复核人 | 项目负责人（2026-11-19 独立复核意见） |
| 复核日期 | 2026-11-19 |
| 复核范围 | C-44、C-45、声明收窄、G4_DRYRUN 证据 |
| 保留意见 | 仅限 test-only Mock/静态边界；R8 及后续未授权 |
