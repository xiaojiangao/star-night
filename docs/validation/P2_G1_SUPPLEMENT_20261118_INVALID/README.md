# G1_SUPPLEMENT 失败尝试归档

> 归档日期：2026-11-18
> 状态：**INVALID；不计入有效验收证据。**
> 原始证据目录：`artifacts/p2-g1-supplement-20261118-invalid/`（本地未跟踪）

该批次是在正式补充批次之前的实现检查尝试：

```text
run_id: p2-g1_supplement-2026-11-18T05-31-41-194Z-ba331c
run_purpose: G1_SUPPLEMENT
reconciliation: INVALID
```

失败原因：

```text
env_clean_status is not verified
Node 测试运行器注入 NODE_TEST_CONTEXT
未被允许键清单识别
```

保留该证据的原因：

- 它是真实失败运行，不应删除或抹掉；
- 它证明核算器会在环境证据不满足门禁时判 `INVALID`，不是无条件给 PASS；
- 正式批次 `...-r2` 已将 `NODE_TEST_CONTEXT` 记录为 known runtime key 并重新核算为 `VALID`。

该目录不是 G1 验收依据。
