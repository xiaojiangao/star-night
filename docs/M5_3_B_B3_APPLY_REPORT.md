# M5.3-B B3.1 — Apply Handler 与恢复执行

> 日期：2026-11-17
> 前置：B2 冻结；B3 边界确认
> 范围：只做 Apply。**Verify、Save、ResultVerifier 尚未实现。**

## 1. 结论

B3.1 已实现：

- `document.apply_edit` Handler：校验 Review Acceptance、proposalHash、acceptedOperationIds，调用 `applyWithApproval`。
- `createDocumentToolRuntime({ enableWriteTools: true })`：
  - 通过 `createApprovalIssuer` 组合审批服务与 ToolGateway；
  - 只注册 `document.apply_edit` 写工具；
  - 默认写工具 ApprovalGate 只描述 apply/save 请求，不签发审批。
- `executeResumedToolCall`：
  - 只接受 `ready_to_execute`；
  - 校验宿主 token；
  - 使用 Checkpoint 的原始调用参数执行 Handler；
  - 根据结果 settle 执行记录（succeeded → settled，denied → canceled，其他 → unknown）。
- Apply 只写受控工作副本，不写 target。

Verify/Save/ResultVerifier 未实现，留给 B3.2/B3.3。

## 2. 代码变更

| 文件 | 变更 |
|---|---|
| `src/core/tool-handlers/document.js` | `document.apply_edit` Handler |
| `src/core/document-tool-runtime.js` | `enableWriteTools`、审批组合、写工具注册、默认 ApprovalGate |
| `src/core/resumed-tool-executor.js`（新增） | 恢复票据 → ToolRuntime → settle |
| `tests/b3-apply.test.mjs`（新增） | B3-01/02 |
| `package.json` | `test:b3-apply` |

## 3. 测试

```text
npm run test:b3-apply   2/2
npm test                536/536
arch:lint               PASS
```

覆盖：

- B3-01：Apply 正常审批 → 工作副本生成、target 字节不变、事务 applied、ToolCall succeeded、Execution settled。
- B3-02：缺少宿主 Approval token → 不执行 Handler，不新增 EditTransaction。

## 4. 已知限制

1. 只有 Apply；Verify/Save 尚未注册，模型目前不能完成保存。
2. 没有 ResultVerifier，业务证据核验仍依赖后续阶段。
3. 没有新增 UI；审批仍由宿主签发。
4. B2 的 Wait/Grant/Resume/Claim 语义未修改。
5. 真实 Provider 未验证；测试使用 MockToolProvider。

## 5. 下一步

B3.2：`document.verify_edit` Handler + 验证证据映射；通过后再做 B3.3 Save + ResultVerifier。
