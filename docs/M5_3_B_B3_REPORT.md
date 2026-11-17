# M5.3-B B3 — 整体验收报告（待签字）

> 日期：2026-11-17
> 状态：**实现完成，提交整体验收；尚未签署 PASS，不启动 B4。**
> 设计基线：`docs/M5_3_B_WRITE_HANDLERS_DESIGN.md` v3
> 前置：B2 已签字冻结（`docs/M5_3_B_B2_FREEZE.md`）

## 1. 交付范围

B3.1–B3.3：

| 阶段 | 提交 | 内容 |
|---|---|---|
| B3.1 | `5f7e905` | Apply Handler + 恢复执行 |
| B3.2 | `bf339e9` | Verify Handler + 证据映射 |
| B3.3 | `9e217cd` | Save Handler + 独立 Save Approval + ResultVerifier |

测试基线：

```text
npm run test:b3-apply    2/2
npm run test:b3-verify   10/10
npm run test:b3-save     9/9
npm test                 555/555
test:docs                21/21
arch:lint                PASS
```

B2 冻结测试（E01–E16、b2-crash 9/9）包含在全量中，无回归。

## 2. B3-01～B3-12 验收矩阵

| ID | 场景 | 证据 |
|---|---|---|
| B3-01 | Apply 正常审批 | `b3-apply` B3-01：工作副本生成，target 字节不变 |
| B3-02 | Apply 无 Approval | `b3-apply` B3-02 / `b3-verify` B3-AUTH-01 |
| B3-03 | Verify 通过 | `b3-verify` B3-V01 |
| B3-04 | Verify 失败 | B3-V02/V03/V05；Save 被 B3-S04 拒绝 |
| B3-05 | Save 复用 Apply token | `b3-save` B3-S02 |
| B3-06 | Save 正常审批 | B3-S01：target 更新，Version + Receipt |
| B3-07 | Save 无独立 Approval | B3-S03 |
| B3-08 | 审批等待期间外部修改 | B3-S05：拒绝覆盖，外部内容保留 |
| B3-09 | 崩溃后恢复再执行 | 见 §4 |
| B3-10 | ResultVerifier 证据缺失/冲突 | B3-S08（incomplete）/ B3-S09（failed） |
| B3-11 | Handler 自报成功但证据不符 | B3-S09 + ToolRuntime 业务失败路径 |
| B3-12 | Token/密钥不出现在持久化/日志 | B2 E13（Token 路径）；发布级日志审计仍为发布门禁 |

## 3. Apply → Verify → Save 真实串联

`tests/b3-save.test.mjs` B3-S01 在同一个真实临时项目中：

1. `document.open(mode:'edit')`
2. `document.propose_edit` + Review Acceptance
3. Apply Approval → Resume → Claim → `document.apply_edit`
4. `document.verify_edit` → `verified`
5. Save Wait → `issueSave()` → Resume → Claim → `document.save`
6. `saveWithApproval` 完成 C3.1 备份/替换/Version/Receipt
7. ResultVerifier 独立核验 `verified`

保存后 target 内容逐字节等于工作副本，Version/Receipt 完整。

## 4. B3-09 真实文件事务恢复证据

B3 Save Handler 不实现文件恢复，只调用 C3.1 `saveWithApproval`。因此恢复证据分两层：

### 4.1 C3.1 真实文件事务崩溃证据（可复用）

`tests/recovery-file.test.mjs`（6/6）使用真实子进程 SIGKILL + 真实 SQLite + 真实文件系统：

- `after-rename`：target 缺失、displaced 是 base → 恢复 base，不重复替换。
- `after-temp`：恢复 base，temp 保留。
- `after-link`：依据 temp 身份补齐 Receipt，不重复替换。
- `after-placement`：补齐证据，第二次恢复无动作。
- 同内容但不是本事务对象：`recovery_required`。

这些用例直接覆盖 `saveWithApproval` 的事务/文件边界，而 B3 Save Handler 只调用该函数。

### 4.2 B3 层分类证据

`tests/b3-verify.test.mjs` B3-09：

- 保存中断且已有 Intent（`saving`）→ ResultVerifier 返回 `recovery_required`；
- 不新增 Version；
- 不执行第二次文件写入。

### 4.3 明确边界

B3 **没有**新增 Handler 级 SIGKILL 用例；它复用 C3.1 的真实事务恢复证据，并在 B3 层验证分类与不重复写入。若要求“Handler 执行中强杀”的独立证据，应作为 B4/专项补充，不在本轮扩大范围。

## 5. ResultVerifier 与执行结算

- Verify Handler 三态：`verified` / `verification_failed` / `verification_incomplete`。
- 当 Verify 返回非 verified 时，ToolRuntime 将工具结果标为 **failed**，保留 `data.content` 与 `verification` 证据；ToolCall（runtime 审计）标 failed。
- 不会出现“Handler 正常返回 → ToolCall succeeded → Agent 认为验证通过”。
- Save：ResultVerifier 非 verified 时返回失败结果（`RESULT_VERIFICATION_*` / `RESULT_RECOVERY_REQUIRED`），Handler success 不能直接成为最终成功。
- `resumed-tool-executor` 按结果 settle：succeeded → settled，denied → canceled，其他 → unknown。

## 6. `document.open(mode:'edit')` 授权边界

- edit Session 只解决 C3.1 的会话模式检查，不授予写权限。
- `b3-verify` B3-AUTH-01：edit Session 下无 ApprovalGrant 调用 `document.apply_edit` → `awaiting_approval`，不创建 EditTransaction。
- 所有写操作仍走 B2 Wait/Grant/Resume/Claim 与 C3.1；B1/B2 默认 `enableWriteTools=false`，写工具不暴露。

## 7. 遗留限制与发布门禁

1. 真实 Provider 未验证；测试使用 MockToolProvider。
2. 没有 UI；审批仍由宿主签发。
3. B4 Kill Switch / Session 生命周期未启动。
4. C4 多文件未启动。
5. 发布级 Token 日志审计未做（发布门禁）。
6. B3-09 的 Handler 级 SIGKILL 证据未单独建立（复用 C3.1，见 §4.3）。
7. C3.1 冻结协议未修改。

## 8. 建议

B3 在冻结范围内实现完成，建议进行最终签字评审：

- 若接受 §4.3 的证据复用边界，可签署 B3 PASS；
- 若要求 Handler 级真实强杀证据，应先补该用例，再签字；
- B4 在签字前不启动。
