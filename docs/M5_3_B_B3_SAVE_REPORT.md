# M5.3-B B3.3 — Save Handler、独立 Save Approval 与 ResultVerifier

> 日期：2026-11-17
> 前置：B3.1 Apply、B3.2 Verify 阶段通过
> 范围：`document.save` + 独立 Save Approval + ResultVerifier + C3.1 真实事务 E2E。**不包含 B4/C4/UI。**

## 1. 结论

B3.3 已实现：

- `document.save` Handler：只调用 `saveWithApproval`，不自行写 target。
- Save Approval 由宿主在 Save Wait 上通过 `issueSave()` 签发；kind=save，绑定 Wait/modelCallId/tool/argsHash/identity/device。
- Handler 校验 `expectedVersionId` / `contentHash` 与可信事务一致；模型不能决定保存哪个版本或 Hash。
- C3.1 `saveWithApproval` 内部仍执行身份/版本复验、备份、替换、Version/Receipt。
- `ResultVerifier` 独立读取事务、Version、Receipt、FileIdentity 与实际文件字节，不信任 Handler 自报。
- 三态结果：`verified` / `verification_failed` / `verification_incomplete`；Save 未完成时返回 `recovery_required`，无法判断时 `unknown`。

B3.1–B3.3 已具备 Apply → Verify → Save 的单文件真实写链路。

## 2. Save 执行边界

```text
document.save
  → Save Wait（宿主 ApprovalGate 描述 kind=save）
  → 宿主 issueSave() 签发独立 Approval
  → Resume → Execution Claim
  → Save Handler
      校验 transactionId / expectedVersionId / contentHash
      → saveWithApproval（C3.1）
  → ResultVerifier（独立证据）
```

禁止：

- 复用 Apply Approval；
- 模型提供/伪造 token；
- Handler 直接 rename/unlink/copy；
- 自行创建备份或第二套恢复状态机；
- 修改 C3.1 冻结协议。

## 3. ResultVerifier

| 工具 | 独立证据 |
|---|---|
| Apply | 事务状态、工作副本 Hash、Apply ToolCall |
| Verify | 由 Verify Handler 自己产生验证记录；ResultVerifier 不重复覆盖 |
| Save | 事务 `saved`、Version、Receipt、目标文件 Hash、result identity |

状态：

- `verified`：必要证据完整且一致。
- `verification_failed`：Version/Receipt/文件 Hash/Identity 确定性不一致。
- `verification_incomplete`：Receipt 或文件证据缺失。
- `recovery_required`：事务仍在 saving/save_failed/verified。
- `unknown`：事务不存在或无法判断。

ToolRuntime 在业务证据非 verified 时返回失败结果（`RESULT_VERIFICATION_*` / `RESULT_RECOVERY_REQUIRED`），Save Handler 的 success 不能直接变成最终成功。

## 4. 代码变更

| 文件 | 变更 |
|---|---|
| `src/core/tool-handlers/document.js` | `document.save` Handler；`document.open` 支持 edit 模式 |
| `src/core/tool-catalog-document.js` | open 模式 enum；Save 已存在定义 |
| `src/core/document-tool-runtime.js` | 注册 save、组合 ResultVerifier |
| `src/core/result-verifier.js`（新增） | Apply/Save 独立证据核验 |
| `src/core/tool-runtime.js` | resultVerifier 接入；成功/失败结果携带 business 状态 |
| `src/core/resumed-tool-executor.js` | 使用 Checkpoint 原始参数执行 |
| `tests/b3-save.test.mjs`（新增） | 9 个用例 |
| `package.json` | `test:b3-save` |

## 5. 测试

```text
npm run test:b3-save   9/9
npm test               553/553
arch:lint              PASS
```

覆盖：

- B3-S01 正常 Save：target 更新、Version/Receipt 完整、ResultVerifier verified
- B3-S02 Apply Approval 不能当 Save Approval
- B3-S03 缺少 Save token 不执行 Handler
- B3-S04 Verify 失败后不能签发 Save Approval
- B3-S05 审批后 target 被外部修改：Save 拒绝覆盖
- B3-S06 工作副本被篡改：Save 拒绝
- B3-S07 重复 Save 幂等：不产生第二份 Version/Receipt
- B3-S08 Receipt 缺失：ResultVerifier `verification_incomplete`
- B3-S09 Receipt Hash 不一致：ResultVerifier `verification_failed`

## 6. B3-01～B3-12 对应

| ID | 证据 |
|---|---|
| B3-01 | B3-S01 |
| B3-02 | B3-S03 / B3.1 B3-02 |
| B3-03 | B3-V01 |
| B3-04 | B3-V02 / B3-S04 |
| B3-05 | B3-S02 |
| B3-06 | B3-S01 |
| B3-07 | B3-S03 |
| B3-08 | B3-S05 |
| B3-09 | B2 E16 + C3.1 恢复用例；B3 不重复执行 |
| B3-10 | B3-S08 |
| B3-11 | B3-S09 |
| B3-12 | B2 E13（Token 路径）；发布级日志审计仍为发布门禁 |

## 7. 已知限制

1. `document.verify_edit` 的 ResultVerifier 不覆盖 Handler 的验证结论；验证失败由 Verify Handler 的三态表达，Save 由事务状态阻止。
2. 真实 Provider 未验证；使用 MockToolProvider。
3. 未做 UI；审批仍由宿主签发。
4. B4 Kill Switch/Session 生命周期、C4 未启动。
5. C3.1 冻结协议未修改。

## 8. 阶段状态

B3.1–B3.3 已完成。**不宣布 M5.3-B 完成**；等待 B3 整体验收后再决定进入 B4。
