# P2 G2 正式验收记录

> 日期：2026-11-18
> 阶段：G2（R3 — JCS 与 `sha256-jcs-v1`）
> 决定：**G2 PASS / CLOSED**
> 适用范围：仅限 R3 的 test-only JCS Mock/静态验证整改与验收
> 依据：
> - `docs/P2_MOCK_VALIDATION_REMEDIATION_PLAN.md`（G0 已批准，G2 仅处理 R3）
> - `docs/P2_MOCK_VALIDATION_G2_AUTHORIZATION_APPLICATION.md`（G2 有条件批准与执行记录）
> - `docs/validation/P2_G2_JCS_REPORT.md`（补强与批次报告）
> - G2 原始批次、补强批次的原始证据

## 1. 验收结论

| 验收项 | 结论 | 依据 |
|---|---|---|
| J-01 对象属性边界 | PASS | 描述符优先；拒绝 getter/setter、非枚举属性、Symbol 属性；getter 调用计数为 0 |
| J-02 数组属性边界 | PASS | 拒绝额外属性、Symbol、非规范索引、accessor/非枚举索引、稀疏数组与显式 `undefined` |
| J-03 Literal canonical | PASS | Payload / Schema Snapshot / 参数 Profile 三条路径均有固定 canonical 断言 |
| J-04 NFC/NFD 不归一化 | PASS | NFC `U+00E9` 与 NFD `U+0065 U+0301` 的 canonical 与 SHA-256 均不同，固定值匹配 |
| J-05 特殊键转义 | PASS | 键含引号、反斜杠、控制字符时 canonical 转义与固定 SHA-256 匹配 |
| J-06 null prototype | PASS（非阻断） | `Object.create(null)` 正向测试通过 |
| 两套实现独立性 | PASS | 参考实现不 import/不调用被测实现，属性边界使用独立代码路径 |
| JCS 固定向量与差分 | PASS | 原 V1–V4 双断言；V5–V7 固定摘要 + literal canonical；差分为 0 |
| 六项 P2-C dry-run | PASS（dry-run 边界） | observed PASS 6/6；`BLOCKED / NOT_VERIFIED` 6/6 |
| 证据持久化与核算 | PASS | 两批补强证据均为 `VALID`，`batch_result=true`、`evidence_directory=true`、退出码 0 |
| 全量回归 | PASS | `npm test` 622/622；`test:docs` 21/21；`arch:lint` PASS |
| 授权范围 | PASS | 未修改 P1/P2 冻结设计、生产代码、依赖或其他未授权阶段 |

**G2 正式结论：PASS / CLOSED（2026-11-18）。**

## 2. 关闭范围

本次正式关闭：

> **P2 G2：R3 `sha256-jcs-v1` 的 test-only JCS Mock/静态验证整改与验收。**

不包含、也不代表：

1. 六项 P2-C 已正式验证。它们在 `G2_DRYRUN` 中仍为 `BLOCKED / NOT_VERIFIED`。
2. 生产 Provider、Adapter、ModelRouter 的 JCS 实现已通过验证。
3. 真实数据库事务、真实 ToolCall 持久化、并发幂等或历史恢复能力已通过验证。
4. `kernelReceipt` 的 Mock 决策等价于生产事务实现。
5. R4 Probe、R5 CAS、R6 Mock Transaction、R7、R8、G3～G6 已完成。
6. P2 全阶段已完成。

## 3. 验收依据与执行链

```text
G0 批准（R1～R8 顺序与门禁）
  → G1 PASS / CLOSED（环境证据 + 记录持久化）
  → G2 有条件批准（方案 A：自包含 test-only JCS 实现）
  → G2 原始 Linux 批次（8/8 自测 + 6/6 dry-run）
  → J-01～J-05 最小补强（+ J-06 可选）
  → G2 补强 Linux 批次（14/14 自测 + 6/6 dry-run）
  → 独立验收（本记录）
```

J-04 的最终核对：实际 `jcs.test.mjs` 中 NFD 固定 canonical 预期为 `{"x":"é"}`（源文件为 `e` + `U+0301`），NFC 为 `{"x":"é"}`；固定 SHA-256 分别对应 `U+00E9` 与 `U+0065 U+0301` 的 canonical 文本。此前的歧义属于材料展示问题，不是断言或实现缺陷。

## 4. 批次身份与证据索引

### 4.1 计入验收的批次

| 批次 | `run_id` | cases / receipts | `test_files_manifest_sha256` | `receipt_root_sha256` | fsync | 退出码 | 核算 |
|---|---|---|---|---|---|---|---|
| G2 原始自测 | `p2-g2_jcs_selftest-2026-11-18T13-31-49-500Z-8721b4` | 8 / 8 | `sha256:da7d5d08…b1d3ed8e` | `sha256:4f2341ea…bb7c0f8` | true / true | 0 | VALID |
| G2 原始 dry-run | `p2-g2_dryrun-2026-11-18T13-31-53-715Z-f720da` | 6 / 6 | `sha256:da7d5d08…b1d3ed8e` | `sha256:b9693bc4…e3bf20c7` | true / true | 0 | VALID |
| G2 补强自测 | `p2-g2_jcs_selftest-2026-11-18T14-10-27-294Z-4eb83d` | 14 / 14 | `sha256:4c239620…fa4dfd5` | `sha256:b16ab1df…4efb8ee` | true / true | 0 | VALID |
| G2 补强 dry-run | `p2-g2_dryrun-2026-11-18T14-10-30-704Z-f80cbc` | 6 / 6 | `sha256:4c239620…fa4dfd5` | `sha256:4266d4de…251d87` | true / true | 0 | VALID |

完整摘要（表格中的缩写以此为准）：

```text
原始自测
  test_files_manifest_sha256: sha256:da7d5d08d9f2ed1ef874258b8df1b5bc82bd704197187101b3af43bab1d3ed8e
  receipt_root_sha256: sha256:4f2341eacf81278a38ffb740c2998161517dfa02dd1dbd241bee23a22bb7c0f8

原始 dry-run
  test_files_manifest_sha256: sha256:da7d5d08d9f2ed1ef874258b8df1b5bc82bd704197187101b3af43bab1d3ed8e
  receipt_root_sha256: sha256:b9693bc4a5abe3a34cbfade72d0ad1f6355f42a76846e5a9a2b6419fe3bf20c7

补强自测
  test_files_manifest_sha256: sha256:4c239620de7299852d6f9bac17388c8d6130e79f84e0e67b93936d304fa4dfd5
  receipt_root_sha256: sha256:b16ab1df700fea3d1ad280f09d4293707d02c1559bcfa3a92402cb1df4efb8ee

补强 dry-run
  test_files_manifest_sha256: sha256:4c239620de7299852d6f9bac17388c8d6130e79f84e0e67b93936d304fa4dfd5
  receipt_root_sha256: sha256:4266d4ded1c26f9cc285ff36779d85ca3285201c6c749299330787ff8e251d87
```

共同身份字段：

```text
test_commit: 3f5d8f6a70892710104a236c2022a5d6ff014059
git_dirty: true
formal_acceptance: false
design_sha256: sha256:4c63d783ea9393e01a8a0fec155ecd4adba650c17c135ac92d4caec2fa2d407e
environment_evidence_sha256: sha256:9f5e50cfd888653a1fe14e6dcf869154a9d87c34a0104ea7c8690e84d282d046
```

`test_commit` 仅表示测试执行时的 Git HEAD 基线；`git_dirty=true` 表示执行时存在未提交变更；实际测试文件身份以 `test_files_manifest_sha256` 为准。不得把本次补强描述为 `3f5d8f6` 干净提交自身已通过验证。

### 4.2 证据路径

原生文件系统（WSL2 ext4）：

```text
/root/p2-evidence/p2-g2-jcs-selftest-linux-20261118T133146Z/
/root/p2-evidence/p2-g2-dryrun-linux-20261118T133152Z/
/root/p2-evidence/p2-g2-jcs-selftest-linux-20261118T141026Z/
/root/p2-evidence/p2-g2-dryrun-linux-20261118T141030Z/
```

交付副本（Windows 可读，字节一致，`SHA256SUMS.txt` 已逐文件复核）：

```text
artifacts/p2-g2-jcs-selftest-linux-20261118T133146Z/
artifacts/p2-g2-dryrun-linux-20261118T133152Z/
artifacts/p2-g2-jcs-selftest-linux-20261118T141026Z/
artifacts/p2-g2-dryrun-linux-20261118T141030Z/
```

每个目录包含：`preflight.json`、`cases.jsonl`、`recording-receipts.jsonl`、`batch-result.json`、`batch-execution.log`、`environment-evidence.json`、`test-files-manifest-start.json`、`test-files-manifest-end.json`、`evidence-reconciliation.json`、`recorder-self-test.log`、`g2-run.log`、`hashes.sha256`、`exit-code.txt`、`SHA256SUMS.txt`。

### 4.3 历史/不计入验收的批次

| 目录/批次 | 状态 | 原因 |
|---|---|---|
| `p2-g2-jcs-selftest-final2-20261118T124949Z/` | 保留，不计入 | Windows 批次 `evidence_directory=false` |
| `p2-g2-dryrun-final-20261118T124952Z/` | 保留，不计入 | Windows 批次 `evidence_directory=false` |
| `p2-g2-jcs-selftest-final-20261118T124941Z/` | 保留，不计入 | 首次 runner 尝试，win32 目录 fsync EPERM，无 batch-result |
| `p2-g2-jcs-selftest-20261118T124639Z/` | 保留，不计入 | 开发期手工 preflight + 测试运行 |
| `p2-g2-dryrun-20261118T124707Z/` | 保留，不计入 | 开发期手工 preflight + 测试运行 |

历史批次未被覆盖、未被删除，也不参与本记录的验收结论。

## 5. 设计基线核对（CRLF/LF）

G1 批次的 `design_sha256` 与 G2 批次不同，已核对为**同一文件的字节形态差异**，不是设计变更：

| 计算对象 | SHA-256 |
|---|---|
| `docs/P2_PROVIDER_CONTRACT_DESIGN.md`（LF） | `4c63d783…2d407e` |
| 同一内容转 CRLF | `db26d639…d94c98` ← G1 的值 |
| `git show e4f1559:…`（v2.3.3 冻结） | `4c63d783…2d407e` |
| `git show 3c49c7d:…`（G1 `test_commit`） | `4c63d783…2d407e` |
| `git show HEAD:…`（G2 `test_commit`） | `4c63d783…2d407e` |

`git diff 3c49c7d..HEAD -- docs/P2_PROVIDER_CONTRACT_DESIGN.md` 为空。

结论：**P2 冻结设计内容未变化。** G1 在 Windows 挂载工作树以 CRLF 读取，G2 在 WSL/Linux 工作树以 LF 读取；`design_sha256` 是原始字节哈希，因此值不同。

建议 G5 preflight 同时记录：

1. 原始文件 SHA-256；
2. 换行归一化后的内容 SHA-256；
3. LF / CRLF 行尾统计；
4. `core.autocrlf` 配置。

该建议不构成 G2 阻断项，也不改变本项目前状态。

## 6. 边界与未验证项

- 只验证 test-only JCS 实现，不验证生产 Provider 实现；
- 参考实现是独立 test-only differential oracle，不是独立认证的 RFC 8785 实现，且与被测实现共享 ECMAScript 数字序列化原语；
- 对象属性边界仅覆盖普通对象与数组的数据属性模型；不识别或抵御 Proxy，不处理 `toJSON()`；
- `kernelReceipt` 是 Mock 决策辅助，不是生产数据库事务或 ToolCall 持久化实现；
- C-06/07/47 只证明当前 Mock fixture 下的 hash 决策，不证明生产幂等、并发插入或事务原子性；
- 固定向量的推导脚本未入库；预期值以硬编码常量形式存在，推导方式见报告；
- 六项 P2-C 仍为 `BLOCKED / NOT_VERIFIED`；
- R4 Probe、R5 CAS、R6 Mock Transaction、R7、R8、G3～G6 未执行；
- 真实 Ollama / DeepSeek、真实网络、真实凭据、SIGKILL、真实 DB 事务未验证。

## 7. 授权状态

| 工作 | 状态 |
|---|---|
| G1 | PASS / CLOSED |
| G2 | **PASS / CLOSED** |
| R4 Probe 迟到结果 | 未授权 |
| R5 CAS 恢复接管 | 未授权 |
| R6 Mock Transaction | 未授权 |
| G3 | 未授权 |
| G5 test-only commit | 未授权 |
| Commit / Tag / Push | 未授权 |
| 真实 Provider 接入 | 未授权 |

## 8. 验收签署

| 项 | 值 |
|---|---|
| 验收结论 | G2 PASS / CLOSED |
| 验收范围 | R3 — JCS 与 `sha256-jcs-v1`，test-only Mock/静态整改 |
| 验收决定方 | 项目负责人（本阶段批准人） |
| 验收日期 | 2026-11-18 |
| reviewer | 项目负责人 |
| review_status | `ACCEPTED` |
| 执行者 | `root`（证据批次 executor） |
| 证据状态 | 两批补强证据 `VALID`；历史批次保留、不计入 |

## 9. 一句话

**G2 的 R3 JCS test-only 整改已通过固定向量、非法输入、对象/数组属性边界、独立差分与两批持久化证据验收，正式关闭；生产实现、六项 P2-C 与后续阶段仍未验证。**
