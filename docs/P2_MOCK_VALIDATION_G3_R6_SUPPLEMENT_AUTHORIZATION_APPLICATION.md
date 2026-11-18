# P2 G3 R6 补充整改授权申请 — Receipt 身份编码

> 日期：2026-11-19
> 状态：**R6 首轮验收未通过；本申请仅请求 R6 最小补强与一次新的 `G3_DRYRUN` 补充批次；R7 / R8 / G3 整体未授权；不包含提交、tag、推送。**
> 依据：
> - R6 独立验收意见（2026-11-19）：`receiptFingerprint()` 存在字符串碰撞
> - `docs/P2_MOCK_VALIDATION_G3_R6_AUTHORIZATION_APPLICATION.md`
> - `docs/validation/P2_G3_R6_REPORT.md`
> - 首轮 R6 批次原始证据（保留，不覆盖）

## 0. 当前状态

| 项 | 状态 |
|---|---|
| R4 | PASS / CLOSED |
| R5 | PASS / CLOSED |
| R6 代码与测试 | 首轮验收未通过；补强待批准 |
| R6 首轮批次 | 保留，不计入 R6 验收 |
| R6 正式验收 | 未通过 |
| R6 补强 | **未授权；本申请为唯一请求** |
| R7 / R8 | 未授权 |
| G3 整体 | 未完成 |
| Commit / Tag / Push | 未授权 |

首轮批次：

```text
run_id: p2-g3_dryrun-2026-11-18T16-10-39-552Z-527e6a
```

该批次保持原样，不修改、不重写、不切换为 PASS；补充批次使用新的 `run_id` 和证据目录。

## 1. 缺陷陈述

当前实现：

```js
function receiptFingerprint(receipts) {
  return receipts
    .map((receipt) => `${receipt.receiptId}:${receipt.toolCallId}`)
    .sort()
    .join('|');
}
```

冒号与竖线没有对字段边界做无歧义编码，可构造碰撞：

```text
已提交：{ receiptId: 'a:b', toolCallId: 'c' }
再次提交：{ receiptId: 'a', toolCallId: 'b:c' }

两者 fingerprint 都是：
a:b:c
```

在相同 `batchId` 下：

1. receipt 重绑定检查按 `receiptId` 查找，`a:b` 与 `a` 不同，不会拦截；
2. fingerprint 相等；
3. 代码可能返回 `duplicate: true`。

这违反已批准条件：“同一 `batchId`、同一 receipt 集合才可以 duplicate；不同集合必须拒绝。”

## 2. 次要确认：同一事务内重复 receiptId

当前 `commit()` 已包含 staging 校验：

```js
const toolCallIds = new Set(staging.toolCalls.map((call) => call.toolCallId));
const receiptIds = new Set(staging.receipts.map((receipt) => receipt.receiptId));
const validStaging = toolCallIds.size === staging.toolCalls.length
  && receiptIds.size === staging.receipts.length
  && staging.receipts.length === staging.toolCalls.length
  && staging.receipts.every((receipt) => toolCallIds.has(receipt.toolCallId));
```

因此同一事务内重复 `receiptId` 会返回 `invalid_staging`，不进入 fingerprint 比较。补强将增加一条断言确认该行为，但不修改 staging 逻辑。

## 3. 最小修复

只替换 `receiptFingerprint()` 的编码方式，使用结构化元组：

```js
function receiptFingerprint(receipts) {
  return JSON.stringify(
    receipts
      .map(({ receiptId, toolCallId }) => [receiptId, toolCallId])
      .sort((left, right) => {
        const leftKey = JSON.stringify(left);
        const rightKey = JSON.stringify(right);
        return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
      }),
  );
}
```

要求：

- 字段边界由 JSON 字符串编码保证，不依赖 `:` 或 `|`；
- 排序后比较，顺序无关；
- 不改变事务模型、状态转换、C-56 或 R5；
- 不引入新依赖。

## 4. 补充负向测试

在 P2-R-05 内增加：

| 测试 | 预期 |
|---|---|
| 原 receipt 集合重复提交 | `duplicate: true` |
| 同 batch、不同 `receiptId` | `identity_conflict` |
| 同 batch、不同 `toolCallId`，且 `receiptId` 相同 | `receipt_rebound`（拒绝，不得 duplicate） |
| 同 batch、不同 `toolCallId`，且 `receiptId` 也不同 | `identity_conflict`（拒绝） |
| 冒号碰撞案例 `a:b/c` vs `a/b:c` | `identity_conflict`（不得 duplicate） |
| 字段包含竖线 `|` 的不同集合 | 不得误判为 duplicate |
| 同一事务内重复 `receiptId` | `invalid_staging` |

说明：`receipt_rebound` 与 `identity_conflict` 都表示拒绝；保留 `receipt_rebound` 作为“同 receiptId 改绑不同 ToolCall”的更具体原因。如果批准方要求统一返回 `identity_conflict`，可在批准时明确。

## 5. 原批次保留方式

- 首轮批次 `p2-g3_dryrun-2026-11-18T16-10-39-552Z-527e6a` 及其 `cases.jsonl`、`recording-receipts.jsonl`、`batch-result.json`、`evidence-reconciliation.json` 原样保留；
- 不修改、不追加、不覆盖、不把其记录改为 PASS；
- 在 R6 报告中标记为“首轮执行，验收未通过，不计入 R6 验收”；
- 补充批次使用新 `run_id`、新目录、新 `test_files_manifest_sha256`、新 receipt。

## 6. 补充验证批次

需要一次新的 `G3_DRYRUN`：

```text
run_purpose: G3_DRYRUN
formal_acceptance: false
run_id: 新的 preflight 生成
evidence_dir: WSL2 原生文件系统，新目录
result: BLOCKED
verification_status: NOT_VERIFIED
claim_scope: mock_behavior
fsync: batch_result=true, evidence_directory=true
reconciliation: VALID
exit_code: 0
```

Case / receipt：P2-R-05，1 Case / 1 receipt。

## 7. 允许修改的文件

| 文件 | 用途 |
|---|---|
| `tests/p2-contract/harness.mjs` | 仅 `receiptFingerprint()` 结构化编码 |
| `tests/p2-contract/remediation.test.mjs` | P2-R-05 增加碰撞与重复 receiptId 负向断言 |
| `docs/validation/P2_G3_R6_SUPPLEMENT_REPORT.md` | 新增：补强专项报告 |
| `docs/validation/P2_G3_R6_REPORT.md` | 标记首轮未通过与补强状态 |
| `docs/P2_MOCK_VALIDATION_G3_R6_AUTHORIZATION_APPLICATION.md` | 同步 R6 验收与补强状态 |
| `docs/P2_MOCK_VALIDATION_G3_R6_SUPPLEMENT_AUTHORIZATION_APPLICATION.md` | 本申请与执行记录 |

不修改：

- `preflight.mjs` / `verify-evidence.mjs` / `run-remediation.mjs`；
- `contract.test.mjs` / `case-metadata.mjs` / C-56；
- R5 grant / CAS 实现与证据；
- P1/P2 冻结设计、`src/`、`package.json`；
- 首轮 R6 批次与 R4/R5/G1/G2 证据。

## 8. 禁止执行

- 不修改事务模型或状态转换；
- 不修改 C-56、R5 或 R4 已验收内容；
- 不运行 R7 / R8 或 G3 整体验收；
- 不修改生产代码、Provider / Adapter / ModelRouter；
- 不使用真实 SQLite、WAL、锁竞争、SIGKILL、真实 Provider、网络或凭据；
- 不覆盖首轮 R6 批次；
- 不 commit、不 tag、不 push。

## 9. 停止条件

1. 首轮或补强批次证据被意外修改；
2. 需要修改事务模型、C-56 或 R5；
3. 需要修改冻结设计；
4. 证据持久化失败、reconciliation 非 VALID、退出码非 0；
5. 发现新的幂等身份缺陷；
6. 需要真实 DB/进程才能证明目标。

停止后保留失败证据，只报告失败项与选项。

## 10. 补强验收标准

1. `receiptFingerprint()` 使用无歧义结构化编码；
2. 原 receipt 集合重复提交 → `duplicate: true`；
3. 同 batch、不同 receiptId → `identity_conflict`；
4. 同 batch、不同 toolCallId → 拒绝，不得 duplicate；
5. 冒号碰撞案例 → `identity_conflict`；
6. 含竖线字段不发生误判；
7. 同一事务内重复 receiptId → `invalid_staging`；
8. 原子提交、失败回滚、rollback、receipt 查询、C-56 回归保持通过；
9. 补充批次 `VALID`、fsync 完整、退出码 0；
10. 首轮批次保留且未被改写；
11. 不声称真实 DB/WAL/崩溃已验证，不声称“不重复派发”已验证。

## 11. 授权申请

| 项 | 内容 |
|---|---|
| 申请阶段 | G3 / R6 补强 |
| 申请范围 | receipt 身份编码无歧义化 + 碰撞负向测试 |
| 申请执行 | 一次新的 `G3_DRYRUN` 补充批次 |
| Case / Receipt | P2-R-05，1 / 1 |
| 是否包含 R7 / R8 | 否 |
| 是否包含 G3 整体验收 | 否 |
| 是否包含提交 | 否 |
| 是否包含生产代码/真实 Provider/SQLite | 否 |
| 申请人 | |
| 申请日期 | |
| 批准决定 | ☑ 有条件批准（仅 R6 补强，一次性执行） |
| 批准人 | 项目负责人 |
| 批准日期 | 2026-11-19 |
| 条件/保留意见 | 见 §11.1 |

### 11.1 正式授权记录（2026-11-19）

批准 R6 补强：

| 项 | 决定 |
|---|---|
| `receiptFingerprint()` 结构化编码 | 批准 |
| 七类断言（重复、冒号碰撞、竖线字段、重绑定、不同集合、staging 重复 receiptId、原行为回归） | 批准 |
| 保留 `receipt_rebound` 差异化错误码 | 批准 |
| P2-R-05 | 1 Case / 1 receipt |
| C-56 | 只做原断言回归 |
| 新批次 | 一次新的 `G3_DRYRUN`，新 `run_id`、目录、manifest、receipt |
| R7 / R8 / G3 整体 | 未授权 |
| Commit / Tag / Push | 未授权 |

批准条件：

1. 只替换 `receiptFingerprint()`，不修改事务模型；
2. 增加冒号碰撞、竖线字段、事务内重复 receiptId 等断言；
3. 原有成功、失败注入、回滚、重复提交与 C-56 断言不回退；
4. 首轮批次原样保留；
5. 新批次独立生成证据；
6. 不扩大到生产代码、真实 SQLite/provider 或进程级测试。

本次是 R6 唯一一次补强复验授权。

## 12. 执行记录

> 待批准后填写。

| 项 | 值 |
|---|---|
| 执行状态 | **R6 补强 PASS / CLOSED（2026-11-19）** |
| `run_id` | `p2-g3_dryrun-2026-11-18T16-21-16-108Z-29c49f` |
| `run_purpose` | `G3_DRYRUN` |
| `formal_acceptance` | `false` |
| P2-R-05 | PASS；`BLOCKED / NOT_VERIFIED` |
| C-56 回归 | PASS（断言未修改） |
| 记录器自测 | 17/17 PASS |
| 证据核算 | `VALID`，0 errors；1 case / 1 receipt |
| fsync / 退出码 | `batch_result=true`、`evidence_directory=true` / 0 |
| 证据目录（原生） | `/root/p2-evidence/p2-g3-r6-dryrun-linux-20261118T162115Z/` |
| 证据目录（交付副本） | `artifacts/p2-g3-r6-dryrun-linux-20261118T162115Z/` |
| 全量回归 | `npm test` 622/622；`test:docs` 21/21；`arch:lint` PASS |
| 专项报告 | `docs/validation/P2_G3_R6_SUPPLEMENT_REPORT.md` |
| 验收记录 | `docs/P2_G3_R6_ACCEPTANCE_RECORD.md` |
| reviewer | 项目负责人 |
| review_status | `ACCEPTED` |

R6 补强完成不自动完成 G3 整体验收。
