# M5.3-B B3.2 — Verify Handler 与验证证据映射

> 日期：2026-11-17
> 前置：B3.1 Apply 阶段通过
> 范围：只做 `document.verify_edit`。**不实现 Save、Save Approval、ResultVerifier、UI。**

## 1. 结论

B3.2 已实现：

- `document.verify_edit` Handler：绑定已完成 Apply 的事务，不验证任意工作副本。
- 验证结果三态：`verified` / `verification_failed` / `verification_incomplete`。
- 证据映射以 C3.1 实际可提供的事务证据为准，不创造理想化证据。
- Verify 不写 target、不代替 Save；失败后 Save 前置门禁拒绝。
- Handler 返回结构化 evidence，供后续 ResultVerifier 独立核验。

## 2. 输入与绑定

输入：

- `transactionId`（必填）
- `acceptanceId` / `proposalHash` / `workingHash`（可选，传入时必须匹配）

Handler 从可信记录派生并校验：

- 事务存在，且属于当前项目；
- proposalHash 与当前提案一致；
- 当前 Review Acceptance 与 `acceptanceId` 一致；
- `workingHash` 与事务工作副本 Hash 一致；
- 事务 `base_version_id` / `base_content_hash` 与提案绑定一致；
- `apply_tool_call_id` 存在且 ToolCall 状态可信；
- 事务有 `base_identity_hash` 与工作副本路径。

伪造 transactionId 或绑定不一致 → 拒绝/失败，不执行验证写入。

## 3. 证据映射

| 证据 | B3.2 实现 |
|---|---|
| Version | 核对事务 `base_version_id` 与提案 baseVersionId；版本记录本身由 C3.1 提供 |
| Receipt | Apply 阶段没有 Save Receipt；核对 `apply_tool_call_id` 与 ToolCall 状态 |
| FileIdentity | 事务 `base_identity_hash` + `_assertBaseCurrent` 的身份/内容复核 |
| Backup | Apply 阶段尚未生成备份；输出 `not_applicable_until_save`，不伪造证据 |
| FileHash | 重新计算工作副本 Hash，与事务 `working_content_hash` 比较 |

ResultVerifier 尚未实现；Handler 的 `verified` 不是最终可信结论。

## 4. 三态与错误语义

| 状态 | 触发 |
|---|---|
| `verified` | 必要证据完整，C3.1 verify 通过 |
| `verification_failed` | 工作副本 Hash、FileIdentity、Version 绑定、提案 Hash 等已确认不符 |
| `verification_incomplete` | 缺 Acceptance、缺 Apply ToolCall、缺身份证据、缺工作副本，或无法完成核验 |

Verify 不修改 target；`B3-V10` 验证 Verify 失败后 `saveWithApproval` 被 `TRANSACTION_NOT_VERIFIED` 拒绝。

## 5. 代码变更

| 文件 | 变更 |
|---|---|
| `src/core/tool-handlers/document.js` | `document.verify_edit` Handler、证据映射、三态 |
| `src/core/tool-catalog-document.js` | Verify 输入可选绑定字段、输出 status/evidence |
| `src/core/document-tool-runtime.js` | 写模式注册 `document.verify_edit` |
| `tests/b3-verify.test.mjs`（新增） | 8 个用例 |
| `package.json` | `test:b3-verify` |

## 6. 测试

```text
npm run test:b3-verify   8/8
npm test                 544/544
arch:lint                PASS
```

覆盖：

- B3-V01 正常 Verify → verified；target 字节不变
- B3-V02 工作副本 Hash 不一致 → verification_failed
- B3-V03 FileIdentity 不一致 → verification_failed
- B3-V04 缺少 Apply 执行回执 → verification_incomplete
- B3-V05 Version 关联错误 → verification_failed
- B3-V07 伪造 transactionId → 拒绝
- B3-V08 重复 Verify → 不重复产生验证记录
- B3-V10 Verify 失败后 Save 前置门禁拒绝

V06（Backup 关联）在 Apply 阶段按 C3.1 契约为 `not_applicable_until_save`，由 V01 断言覆盖；V09（target 不变）由 V01 断言覆盖。

## 7. 已知限制

1. ResultVerifier 未实现，`verified` 尚未形成最终工具级结论。
2. Save / Save Approval 未实现。
3. Backup 证据在 Apply 阶段不适用，不得为了表格伪造。
4. UI 未做；B4/C4 未启动。
5. C3.1 冻结协议未修改。

## 8. 下一步

B3.3：`document.save` + 独立 Save Approval + ResultVerifier；通过后再进入 B4。
