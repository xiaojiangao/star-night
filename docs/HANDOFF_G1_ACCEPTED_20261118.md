# StartNight 交接文档 — G1 正式验收通过

> 日期：2026-11-18
> 分支：`m0a-runtime`
> 远端：`origin` → `http://38.55.194.91:7300/xiaojiangao/startnight.git`
> 当前基线：G1 正式验收 **PASS / CLOSED**
> 交接目的：换机/换会话继续；不重新打开已关闭的 G1，不提前进入 G2

## 1. 一分钟结论

P2 的 G1 证据门禁已关闭：

- R1 环境证据：**CLOSED**
- R2 两阶段记录持久化：**CLOSED**
- G1 正式验收：**PASS / CLOSED**
- `G1_SUPPLEMENT` 正式批次：`VALID`
- G2、JCS、Probe、CAS、Mock Transaction：**未授权**
- 原 56 项 P2-C：**没有重跑，没有通过**

G1 通过只表示：

> 证据记录器、实际测试进程环境证据、两阶段落盘和只读核算已经达到 G1 验收要求。

不表示 Provider Contract、真实 Provider 或 56 项 P2-C 已通过。

## 2. 关键状态

| 项 | 状态 |
|---|---|
| G1_SUPPLEMENT | `VALID` |
| R1 环境证据 | CLOSED |
| R2 记录持久化 | CLOSED |
| G1 正式验收 | PASS / CLOSED |
| G2 | 未授权 |
| JCS | 未授权 |
| Probe | 未授权 |
| CAS | 未授权 |
| Mock Transaction | 未授权 |
| 真实 Provider | 未授权 |
| P1/P2 冻结设计 | 保持不变 |

## 3. 正式验收批次

```text
run_id: p2-g1_supplement-2026-11-18T05-33-08-879Z-bc2a48
run_purpose: G1_SUPPLEMENT
formal_acceptance: false
test_commit: 3c49c7d8350088865eac197bb5f0a0a0750dbd1c
test_files_manifest_sha256: sha256:77475171a2d065315c5fcdf4fe80eab2976dc32d16ebe4198faeeea0cb01b2df
manifest_end_sha256: sha256:77475171a2d065315c5fcdf4fe80eab2976dc32d16ebe4198faeeea0cb01b2df
execution_status: SUCCESS
reconciliation: VALID
cases: 3
receipts: 3
recording errors: 0
```

## 4. R1 / R2 结论

### R1 环境证据

```text
isolation_command: unshare -Urn /home/admin/.local/bin/node tests/p2-contract/run-supplement.mjs
isolation_status: verified
host_netns: net:[4026531840]
self_netns: net:[4026532223]
netns_differs: true

env_clean_command: env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/tmp TMPDIR=/tmp
env_clean_status: verified
unexpected_keys: []
known_runtime_keys: [NODE_TEST_CONTEXT]
```

`verified` 只表示本次补充批次对声明的隔离/清理检查取得了可复核证据，不代表整个 OS 环境绝对安全或完全隔离。

### R2 记录持久化

```text
case PENDING
  → case fsync
  → receipt PASS
  → receipt fsync
  → batch-result.json
  → 只读核算
  → VALID
```

故障注入覆盖：

- `case_write`
- `case_fsync`
- `receipt_write`
- `receipt_fsync`

记录器自测：`17/17 PASS`。

`receipt_fsync` 失败时，即使 receipt 文件可读且含 PASS，也不生成 `batch-result.json`，批次失败，该 receipt 不计入有效证据。

## 5. 证据位置

正式证据（本地未跟踪）：

```text
artifacts/p2-g1-supplement-20261118-r2/
```

Git 归档副本：

```text
docs/validation/P2_G1_SUPPLEMENT_20261118/
```

失败尝试（保留，不计入验收）：

```text
artifacts/p2-g1-supplement-20261118-invalid/
docs/validation/P2_G1_SUPPLEMENT_20261118_INVALID/
```

验收记录：

```text
docs/P2_G1_ACCEPTANCE_RECORD.md
```

补充批次报告：

```text
docs/validation/P2_G1_SUPPLEMENT_REPORT.md
```

G1 历史 dry-run 报告：

```text
docs/validation/P2_G1_EVIDENCE_RECORDER_REPORT.md
```

## 6. 关键文件

| 文件 | 用途 |
|---|---|
| `tests/p2-contract/preflight.mjs` | 批次身份、Git、设计/测试文件哈希、环境命令 |
| `tests/p2-contract/harness.mjs` | 两阶段记录、receipt、故障分类、身份校验 |
| `tests/p2-contract/evidence.test.mjs` | 17 项记录器自测与故障注入 |
| `tests/p2-contract/supplement.test.mjs` | G1_SUPPLEMENT 受控样本与环境证据 |
| `tests/p2-contract/run-supplement.mjs` | 补充批次 runner、batch-result、目录 fsync |
| `tests/p2-contract/run-supplement.sh` | WSL 隔离启动 wrapper，记录 host netns |
| `tests/p2-contract/verify-evidence.mjs` | 只读证据核算器 |
| `tests/p2-contract/case-metadata.mjs` | 56 项证据描述元数据（不改变测试断言） |

## 7. 复现 G1_SUPPLEMENT

在 WSL Debian 中：

```bash
cd /mnt/c/workspaces/startnight
bash tests/p2-contract/run-supplement.sh /home/admin/p2-evidence/<new-run-dir>
```

wrapper 会：

1. 记录 host netns；
2. 在 `unshare -Urn` 中启动 runner；
3. 用 `env -i` 清理环境；
4. 生成新 `run_id`，不覆盖旧批次；
5. 运行记录器自测和受控样本；
6. 生成 `batch-result.json`；
7. 运行只读核算器。

注意：不要修改已验收批次的证据；不要用旧批次的环境证据嫁接到新批次。

## 8. 验证命令

```bash
npm ci
npm test                      # 最近一次为 622/622；G1 改动仅在 tests/p2-contract，不在顶层 glob
npm run test:docs             # 21/21
npm run arch:lint             # PASS
node --no-warnings --test --test-concurrency=1 tests/p2-contract/evidence.test.mjs  # 17/17
```

G1_SUPPLEMENT 需要 WSL + `unshare -Urn`，不要用 Windows 直接运行替代。

## 9. 明确不做什么

- 不重跑原 56 项 P2-C；
- 不修改 P1/P2 冻结设计；
- 不修改 `src/` 或生产 Provider；
- 不实现 JCS、Probe、CAS、Mock Transaction；
- 不进入 G2；
- 不连接 Ollama、DeepSeek 或真实网络 Provider；
- 不提交/打 tag/推送未经授权的证据或生产代码。

G1 已关闭，不需要继续为 G1 增加整改。

## 10. 下一步

如果继续，只能先提交 **G2 独立授权申请**。

G2 只处理 R3 JCS；不得因为 G1 通过而自动继承 JCS、Probe、CAS、Mock Transaction 或真实 Provider 授权。

## 11. 一句话

**G1 的证据链已经关闭；下一阶段是 G2 的独立授权，不是自动进入 Provider 实现。**
