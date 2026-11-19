# P2 G4 R7 独立授权申请 — 逻辑请求结算与隔离键

> 日期：2026-11-19
> 状态：**R7 正式验收 PASS / CLOSED（2026-11-19）；R8 / G4.5 / G5 / G6 未授权；不包含提交、tag、推送。**
> 依据：
> - `docs/P2_MOCK_VALIDATION_REMEDIATION_PLAN.md` §10（R7）与 G4 门禁
> - `docs/P2_G3_R6_ACCEPTANCE_RECORD.md`（R6 PASS / CLOSED）
> - G1/G2/G3 已验收的证据协议
> 阶段映射：R7 属于计划中的 **G4** 门禁；本申请只请求 R7，不包含 R8 或 G4 整体验收。

## 0. 当前状态

| 项 | 状态 |
|---|---|
| R4 | PASS / CLOSED |
| R5 | PASS / CLOSED |
| R6 | PASS / CLOSED |
| R7（C-44/C-45 + 静态声明收窄） | **未授权；本申请为本阶段唯一请求** |
| R8 | 未授权 |
| G3 整体 | 未申请整体验收 |
| G4.5 / G5 / G6 | 未授权 |
| Commit / Tag / Push | 未授权 |
| 真实 Provider / 网络 / 凭据 / SIGKILL / SQLite | 未授权 |
| P1 / P2 冻结设计 | 保持不变 |

R4/R5/R6 PASS 不构成 R7 执行授权；本申请不修改已验收阶段的实现、证据或报告。

## 1. 申请目的

申请获得 **R7 单项执行授权**：

1. 补强 C-44：同一逻辑请求只结算一次；
2. 补强 C-45：按 `provider + endpoint + protocol` 键隔离熔断状态；
3. 收窄静态/Mock 用例的声明范围，修正 `limitations` 与报告措辞；
4. 建立 PASS / FAIL / NOT_VERIFIED / DEFERRED 的分层结果表述，避免把降级项算成 PASS。

R7 只证明 test-only Mock 行为与设计文本声明；不证明真实并发、真实进程、真实 DB 或生产 Provider。

## 2. 当前问题

### 2.1 C-44

当前测试：

```js
const breaker = new CircuitBreaker({ threshold: 3 });
breaker.recordFailure(1000);
assert.equal(breaker.failures.length, 1);
```

只证明一次 `recordFailure` 增加一次失败记录，没有证明：

- 同一逻辑请求重试 3 次，最终失败只结算 1 次；
- 重试过程中成功不结算失败；
- 并发/迟到结果不重复结算；
- generation 不匹配的结果不生效；
- 认证/参数/协议错误不计入熔断失败窗口。

### 2.2 C-45

当前测试使用两个独立 `CircuitBreaker` 实例，只证明两个对象互不影响，没有证明：

- 使用 `provider + endpoint + protocol` 键的注册表；
- 同一键共享状态；
- 不同键完全隔离；
- 一个 endpoint 熔断不影响另一个；
- 键变更/恢复不误用旧状态。

### 2.3 静态/Mock 声明过宽

计划 §10.3 要求收窄以下用例的声明：

| 用例 | 当前实际验证 | 应写为 |
|---|---|---|
| C-20 | 测试源码关键词扫描 | 测试源码未发现网络 API 引用；不是运行时绝对无网络 |
| C-32 | 设计文档出现 Locality 角色名 | 设计文本包含责任主体；不是 Locality 职责已验证 |
| C-39 | 设计文档包含 Run/Wait/Checkpoint 关键词 | 设计文本包含持久化位置；不是恢复机制已完整验证 |
| C-42/C-43 | Mock Endpoint 分类 | Mock 连接目标分类通过；不是真实代理/DNS/Socket Peer 安全 |
| C-46/C-54/C-55 | 内存状态机恢复 | Mock 状态转换通过；不是真实 SIGKILL/重启恢复 |

## 3. R7 允许范围

仅限 test-only 与文档：

1. `CircuitBreaker` 增加逻辑请求结算语义；
2. 新增 test-only `CircuitBreakerRegistry`，按 `provider + endpoint + protocol` 键管理实例；
3. 补强 C-44 / C-45 断言；
4. 更新受影响用例的 `limitations` 与报告措辞；
5. 建立 static / mock 分层状态表。

不修改：

- `TurnState`、Mock Transaction、grant/CAS（R4–R6 已验收）；
- C-52 / C-53 / C-56 断言；
- JCS / `sha256-jcs-v1`；
- P1/P2 冻结设计、`src/`、生产 Provider；
- 已验收阶段证据。

## 4. C-44 补强要求

### 4.1 逻辑请求结算

新增 test-only 接口，例如：

```text
settleRequest({ requestId, outcome, now, generation, errorClass })
```

语义：

- 同一 `requestId` 只允许结算一次；
- 重复结算返回 `{ applied: false, reason: 'already_settled' }`；
- 成功结算不增加失败计数；
- 失败结算增加一次失败计数（在声明层级内）；
- 并发/迟到结果使用同一 `requestId` 时，只第一次生效。

### 4.2 必须覆盖

1. 同一逻辑请求重试 3 次，最终失败只结算 1 次；
2. 重试过程中成功：不结算失败；
3. 并发/迟到结果不重复结算；
4. `generation` 不匹配的结果不生效；
5. 认证/参数/协议错误结算但不计入熔断失败窗口；
6. 不同逻辑请求各自结算。

### 4.3 结果边界

- 只证明 test-only 逻辑请求模型；
- 不证明真实 Provider 重试、真实并发或真实网络。

## 5. C-45 补强要求

### 5.1 注册表

新增 test-only `CircuitBreakerRegistry`：

```text
get({ provider, endpoint, protocol }) -> CircuitBreaker
```

- 键由 `provider + endpoint + protocol` 组成；
- 同一键返回同一实例；
- 不同键返回不同实例；
- 不使用全局单例。

### 5.2 必须覆盖

1. 同一键共享状态；
2. 不同键完全隔离；
3. 一个 endpoint 熔断不影响另一个；
4. 键变更后新键从 `closed` 开始，不复用旧状态；
5. 切回旧键时只读取该键自身状态，不误用其他键状态。

### 5.3 结果边界

- 只证明 Mock 注册表隔离；
- 不证明真实 Provider/Endpoint 的进程级隔离。

## 6. 静态/Mock 声明收窄

### 6.1 limitations 更新

`tests/p2-contract/case-metadata.mjs` 中至少更新：

- C-20、C-32、C-39、C-42、C-43、C-46、C-54、C-55；
- C-44、C-45 的 limitations 改为 R7 后的准确表述。

统一要求：

- 静态用例写明“仅检查设计文本或测试源码”；
- Mock 用例写明“仅证明 test-only 参考模型”；
- 不出现“运行时绝对无网络”“Locality 职责已验证”“恢复机制已完整验证”“真实代理/DNS/Socket Peer 安全”等扩大声明。

### 6.2 报告分层

R7 报告必须：

- static 与 mock 分列；
- 每个用例列出 `verification_level`、`claim_scope`、`verification_status`、`limitations`；
- 不使用“PASS 总数”掩盖层级；
- 不具备证据的项使用 `NOT_VERIFIED` 或 `DEFERRED`，不强行补成 PASS。

### 6.3 状态语义

| 状态 | 含义 | 报告处理 |
|---|---|---|
| PASS | 在声明的层级与范围内通过 | `result=PASS`、`verification_status=VERIFIED` |
| FAIL | 在声明层级内失败 | `result=FAIL`；保留失败证据 |
| NOT_VERIFIED | 证据不足 | `result=BLOCKED`；写明缺口 |
| DEFERRED | 明确推迟 | `result=BLOCKED`；写明责任阶段 |

G4_DRYRUN 批次本身统一为 `BLOCKED / NOT_VERIFIED`；PASS/VERIFIED 只在报告中按声明层级标注，不把 dry-run 算成正式验收。

## 7. 证据协议

一次新的 `G4_DRYRUN` 批次：

```text
run_purpose: G4_DRYRUN
formal_acceptance: false
run_id: 新的 preflight 生成
evidence_dir: WSL2 原生文件系统，新目录
result: BLOCKED
verification_status: NOT_VERIFIED
claim_scope: 按用例（mock_behavior / design_contract）
fsync: batch_result=true, evidence_directory=true
reconciliation: VALID
exit_code: 0
```

建议批次用例（10 个）：

```text
C-20、C-32、C-39、C-42、C-43、
C-44、C-45、C-46、C-54、C-55
```

如果批准方希望缩小批次，可只跑 C-44 / C-45，其余 8 项仅在报告中更新 limitations；默认建议 10 项，以同时证明声明收窄和 static/mock 分列。

## 8. 允许修改的文件

| 文件 | 用途 |
|---|---|
| `tests/p2-contract/harness.mjs` | `CircuitBreaker` 逻辑请求结算、`CircuitBreakerRegistry` |
| `tests/p2-contract/contract.test.mjs` | 补强 C-44 / C-45；其余受影响用例断言不变 |
| `tests/p2-contract/case-metadata.mjs` | 更新 C-20/32/39/42/43/44/45/46/54/55 的 limitations |
| `tests/p2-contract/preflight.mjs` | 允许 `G4_DRYRUN` |
| `tests/p2-contract/verify-evidence.mjs` | 只读核算器支持 `G4_DRYRUN` |
| `tests/p2-contract/run-g4.mjs` | 新增：G4 批次编排（不修改 R4–R6 的 `run-remediation.mjs`） |
| `docs/validation/P2_G4_R7_REPORT.md` | 新增：R7 报告与分层状态表 |
| `docs/P2_MOCK_VALIDATION_G4_R7_AUTHORIZATION_APPLICATION.md` | 本申请与执行记录 |

不修改：

- R4/R5/R6 已验收实现与证据；
- C-52 / C-53 / C-56 断言；
- JCS / `sha256-jcs-v1`；
- P1/P2 冻结设计、`src/`、`package.json`；
- G1/G2/G3 证据。

## 9. 禁止执行

- 不修改 P1/P2 冻结设计；
- 不修改 R4/R5/R6 已验收实现、证据或报告；
- 不修改 C-52/C-53/C-56；
- 不运行 R8 / G4.5 / G5 / G6；
- 不修改生产代码、Provider / Adapter / ModelRouter；
- 不使用真实 Ollama / DeepSeek、真实网络、真实凭据；
- 不做真实 SIGKILL、真实进程并发或真实 SQLite/WAL；
- 不把 Mock 行为或静态文本扫描宣称为真实运行时安全；
- 不 commit、不 tag、不 push。

## 10. 停止条件

1. 需要修改 P1/P2 冻结设计才能通过；
2. 需要修改 C-52/C-53/C-56 或 R4–R6 已验收内容；
3. 需要真实 Provider/网络/进程/DB 才能证明 C-44/C-45；
4. 证据持久化失败、reconciliation 非 VALID、退出码非 0；
5. 报告无法把 PASS / NOT_VERIFIED / DEFERRED 分层；
6. 发现新的契约缺陷。

停止后保留失败证据，只报告失败项与选项。

## 11. 验收标准

### 11.1 C-44

1. 同一逻辑请求重试 3 次只结算 1 次；
2. 重试成功不结算失败；
3. 并发/迟到结果不重复结算；
4. generation 不匹配结果不生效；
5. 认证/参数/协议错误不计入失败窗口；
6. 不同逻辑请求各自结算。

### 11.2 C-45

1. 同一键共享状态；
2. 不同键完全隔离；
3. 一个 endpoint 熔断不影响另一个；
4. 键变更后新键从 closed 开始；
5. 切回旧键不误用其他键状态。

### 11.3 声明与报告

1. C-20/32/39/42/43/46/54/55 的 limitations 已收窄；
2. static 与 mock 分列；
3. 每个用例有 `limitations` 与 `verification_status`；
4. PASS 必须对应 VERIFIED；NOT_VERIFIED / DEFERRED 不强行补成 PASS；
5. G4_DRYRUN 统一为 BLOCKED / NOT_VERIFIED。

### 11.4 证据与回归

1. 批次 `VALID`、fsync 完整、退出码 0；
2. 全量回归 `npm test`、`test:docs`、`arch:lint` 通过；
3. C-52/C-53/C-56 与 R4–R6 证据未回退。

## 12. 授权申请（R7）

| 项 | 内容 |
|---|---|
| 申请阶段 | G4 / R7 |
| 申请范围 | C-44 逻辑请求结算、C-45 隔离键、静态/Mock 声明收窄 |
| 申请执行 | test-only 修改 + 一次 `G4_DRYRUN` 批次 |
| 建议批次用例 | C-20、C-32、C-39、C-42、C-43、C-44、C-45、C-46、C-54、C-55 |
| 是否包含 R8 / G4.5 / G5 / G6 | 否 |
| 是否包含提交 | 否 |
| 是否包含生产代码/真实 Provider/SIGKILL/SQLite | 否 |
| 申请人 | |
| 申请日期 | |
| 批准决定 | ☑ 有条件批准（仅 R7，一次 G4_DRYRUN） |
| 批准人 | 项目负责人 |
| 批准日期 | 2026-11-19 |
| 条件/保留意见 | 见 §12.1 两个补充条件 |

### 12.1 正式授权记录（2026-11-19）

批准 R7 单项执行；批次范围采用 10 个用例，不缩小到 C-44/C-45 两项。

**补充条件一：C-44 终态结算**

1. `settleRequest()` 处理逻辑请求的终态结果，不是每次重试的中间结果；
2. 只有终态时才登记 `requestId` 已结算；
3. `generation` 不匹配时返回未应用，且不得消耗结算资格；后续合法 generation 仍可结算；
4. 认证、参数、协议错误可完成结算，但不增加熔断失败计数；
5. 同一 `requestId` 后续重复提交，不论结果是否相同，均返回 `already_settled`；
6. “并发/迟到结果”仅指 test-only 模型中的顺序/迟到调用，不表述为真实线程并发或生产并发安全。

**补充条件二：C-45 结构化隔离键**

1. 使用 `JSON.stringify([provider, endpoint, protocol])` 作为键；
2. 三个字段均须为非空字符串；
3. 按完整组合精确区分；
4. 不做大小写转换或 URL 归一化；
5. 同一组合返回同一实例，不同组合返回不同实例；
6. 新键从 `closed` 开始；切回旧键只恢复旧键自己的状态；
7. 增加分隔符碰撞负向断言。

**批准范围：**

| 项 | 决定 |
|---|---|
| C-44 逻辑请求终态结算 | 批准 |
| C-45 CircuitBreakerRegistry | 批准 |
| 静态声明收窄 | 批准 |
| 元数据 | 批准 |
| 批次 | 一次 `G4_DRYRUN`，10 个用例 |
| 证据 | 新 run_id、新 WSL2 原生目录、新 manifest、独立 receipts |
| R8 / G4.5 / G5 / G6 | 未授权 |
| Commit / Tag / Push | 未授权 |

禁止事项维持申请原文。R7 通过后再单独评审 R8；R7 不自动打开 G4.5、G5 或 G6。

未获得书面批准前：

- 不修改 `tests/p2-contract/` 中的 R7 实现；
- 不新增 `CircuitBreakerRegistry` / `run-g4.mjs`；
- 不运行 `G4_DRYRUN`；
- 不提交、不打 tag、不推送。

## 13. 执行记录

> 待 R7 授权批准后填写。

| 项 | 值 |
|---|---|
| 执行状态 | R7 自测完成，待独立验收 |
| `run_id` | `p2-g4_dryrun-2026-11-18T16-43-54-080Z-a19eb4` |
| `run_purpose` | `G4_DRYRUN` |
| `formal_acceptance` | `false` |
| C-44 | PASS；`BLOCKED / NOT_VERIFIED` |
| C-45 | PASS；`BLOCKED / NOT_VERIFIED` |
| 静态声明收窄 | 10 项 limitations 已更新；static/mock 分列 |
| 记录器自测 | 17/17 PASS |
| 证据核算 | `VALID`，0 errors；10 cases / 10 receipts |
| fsync / 退出码 | `batch_result=true`、`evidence_directory=true` / 0 |
| 证据目录（原生） | `/root/p2-evidence/p2-g4-r7-dryrun-linux-20261118T164353Z/` |
| 证据目录（交付副本） | `artifacts/p2-g4-r7-dryrun-linux-20261118T164353Z/` |
| 全量回归 | `npm test` 622/622；`test:docs` 21/21；`arch:lint` PASS |
| 专项报告 | `docs/validation/P2_G4_R7_REPORT.md` |
| reviewer | 项目负责人（2026-11-19 独立复核） |
| review_status | `ACCEPTED` |

R7 已正式关闭，不自动授权 R8、G4.5、G5 或 G6；这些阶段需单独授权。

正式验收记录：`docs/P2_G4_R7_ACCEPTANCE_RECORD.md`。
