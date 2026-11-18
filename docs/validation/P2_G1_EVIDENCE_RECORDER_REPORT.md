# P2 G1 证据记录器专项报告

> 日期：2026-11-18
> 阶段：G1（R1 preflight / 批次身份；R2 证据记录器）
> 状态：**G1 执行完成；G1 正式验收已于 2026-11-18 通过（见 `docs/P2_G1_ACCEPTANCE_RECORD.md`）；本报告是 dry-run 历史记录，不是 P2-C 验收。**
> 授权依据：`docs/P2_MOCK_VALIDATION_G1_AUTHORIZATION_APPLICATION.md` 有条件批准（2026-11-18）
> 证据目录：`artifacts/p2-g1-dryrun-20261118-win-r2/`

## 1. 结论

G1 完成了两项基础设施整改：

- preflight 单一生成批次身份、环境、Git 信息和测试文件哈希；
- 证据记录器补齐字段、绑定批次身份、身份不可覆盖、失败即终止，并有负向自测。

G1_DRYRUN 结果：

```text
原测试 observed_test_outcome: 56 PASS
记录器 recording_status:       56 PASS
P2-C 正式 result:              56 BLOCKED
P2-C verification_status:      56 NOT_VERIFIED
run_purpose:                   G1_DRYRUN
formal_acceptance:             false
```

**这不是 56/56 P2-C 验收。** 只证明记录器能在 56 项现有测试上生成完整、唯一、不可覆盖、绑定批次身份的证据。

## 2. 批次身份

| 字段 | 值 |
|---|---|
| `run_id` | `p2-g1_dryrun-2026-11-18T03-19-57-006Z-e15f96` |
| `run_purpose` | `G1_DRYRUN` |
| `formal_acceptance` | `false` |
| `test_commit` | `3c49c7d8350088865eac197bb5f0a0a0750dbd1c` |
| `git_branch` | `m0a-runtime` |
| `git_dirty` | `true`（G1 测试整改尚未提交，符合 G1 dry-run） |
| `design_version` | `v2.3.3` |
| `design_sha256` | `sha256:db26d639b958a909b4d864d705f2aff12e08ef091287ca2000a3856d31d94c98` |
| `test_files_manifest_sha256` | `sha256:fd7ebaa9219a161133ca0827fa6a07c22d49b0741d64f4c5c83ba98b7ada0e40` |
| `executor` | `admin` |

环境：

```text
platform: win32
os: Windows_NT 10.0.26200
node: v22.19.0
isolation: not-recorded
env_clean: not-recorded
```

G1 dry-run 不要求 clean worktree；正式 G5 批次必须在 G4.5 提交后的 clean commit 上运行。

## 3. 证据记录器自测

命令：

```text
node --no-warnings --test --test-concurrency=1 tests/p2-contract/evidence.test.mjs
```

结果：**13/13 PASS**。

覆盖：

1. preflight 生成确定身份、排序后的测试文件哈希和 manifest hash；
2. G1_DRYRUN 有效记录为 `BLOCKED` / `NOT_VERIFIED`，同时保留 `observed_test_outcome`；
3. 失败的测试记录 `observed_test_outcome=FAIL`，并保留错误信息；
4. `runRecordedCase` 在断言失败时先记录 FAIL，再重抛错误；
5. `meta` 不可覆盖 `run_id` 等批次身份字段；
6. 缺字段失败；
7. 缺 preflight 失败，不静默跳过；
8. 重复 `case_id` 拒绝；
9. 非法枚举拒绝；
10. `PASS` 但 `verification_status!=VERIFIED` 拒绝；
11. `executor==reviewer` 拒绝；
12. 证据写入失败使批次失败；
13. 记录身份来自 preflight，环境变量不能覆盖。

日志：`artifacts/p2-g1-dryrun-20261118-win-r2/recorder-self-test.log`

补充回归：

```text
npm test:              622/622 PASS
npm run test:docs:     21/21 PASS
npm run arch:lint:     PASS
```

## 4. 56 项 dry-run

命令：

```text
P2_PREFLIGHT=<preflight.json> node --no-warnings --test --test-concurrency=1 tests/p2-contract/contract.test.mjs
P2_PREFLIGHT=<preflight.json> node --no-warnings --test --test-concurrency=1 tests/p2-contract/static/scan.test.mjs
```

结果：

```text
mock/contract: 51/51 observed PASS
static:         5/5 observed PASS
total:         56/56 observed PASS
```

逐项记录：

```text
rows: 56
unique case_id: 56
run_id: 56 条全部一致
run_purpose: 56 条全部为 G1_DRYRUN
formal_acceptance: 56 条全部为 false
result: 56 条全部为 BLOCKED
verification_status: 56 条全部为 NOT_VERIFIED
observed_test_outcome: 56 条 PASS
recording_status: 56 条 PASS
verification_level: mock 42 / static 14
claim_scope: design_contract 38 / mock_behavior 18
reviewer: null
review_status: PENDING
缺失必需字段: 0
```

日志：

- `artifacts/p2-g1-dryrun-20261118-win-r2/dry-run-contract.log`
- `artifacts/p2-g1-dryrun-20261118-win-r2/dry-run-static.log`
- `artifacts/p2-g1-dryrun-20261118-win-r2/cases.jsonl`

## 5. expected 与 actual

- `expected` 在测试执行前由 `case-metadata.mjs` 提供；
- `actual` 在测试执行后由 `runRecordedCase` 生成；
- `actual` 不读取 `expected`；
- 测试失败时 `actual` 记录 `test_outcome=FAIL` 和实际错误信息；
- 示例记录中 `expected` 为设计/测试预期，`actual` 为执行观察结果，来源分离。

已知限制：当前 `expected` 对部分弱断言用例采用“现有测试实际断言”的描述（如 C-10、C-44、C-45、C-52、C-53、C-56），没有把它们写成尚未验证的设计目标。

## 6. 文件变更

修改：

```text
tests/p2-contract/harness.mjs
tests/p2-contract/contract.test.mjs
tests/p2-contract/static/scan.test.mjs
```

新增：

```text
tests/p2-contract/preflight.mjs
tests/p2-contract/case-metadata.mjs
tests/p2-contract/evidence.test.mjs
docs/validation/P2_G1_EVIDENCE_RECORDER_REPORT.md
```

未修改：

```text
src/**
docs/P2_PROVIDER_CONTRACT_DESIGN.md
docs/REAL_PROVIDER_GATE_DESIGN_v1.md
docs/P1_*.md
docs/P2_PROVIDER_CONTRACT_FREEZE*.md
package.json / package-lock.json
```

`git diff --stat` 见 `artifacts/p2-g1-dryrun-20261118-win-r2/diff-stat.txt`。

## 7. G1 退出条件核对

| 条件 | 结果 |
|---|---|
| 记录器自测全部 PASS | ✅ 13/13 |
| 56 项 dry-run 完成记录器调用、无字段缺失 | ✅ 56/56 |
| 未修改行为断言、fixture、Mock 模型 | ✅ 仅改包装器/元数据 |
| expected/actual 来源独立 | ✅ actual 执行后生成 |
| run_id/run_purpose/formal_acceptance/test_commit/design_sha256 来自 preflight | ✅ |
| 每条记录绑定批次身份 | ✅ |
| 缺 preflight/目录、写入失败、重复 case_id、非法枚举失败 | ✅ 自测覆盖 |
| G1_DRYRUN 全部 result=BLOCKED、verification_status=NOT_VERIFIED | ✅ 56/56 |
| 测试失败保留 FAIL 记录 | ✅ 自测覆盖 |
| executor/reviewer 分离，review_status=PENDING | ✅ |
| 证据写入失败不产生完整报告 | ✅ 批次失败 |
| git diff 仅限允许文件 | ✅ |
| 报告不把 dry-run 写成 P2 验收 | ✅ |

## 8. 未完成与限制

G1 没有处理，也不得声称已处理：

- JCS / RFC 8785 整改（G2）；
- Probe 过期与清理（G3）；
- 恢复者 CAS 接管（G3）；
- Mock Transaction all-or-nothing（G3）；
- C-44/C-45 补强（G4）；
- 生产 Provider/Adapter/ModelRouter；
- 真实 Ollama/DeepSeek、真实网络、真实凭据；
- 真实 SIGKILL、真实数据库事务；
- P3～P6。

因此：

> **G1 完成不等于 P2 Mock/静态验证通过。56 项 observed PASS 只是记录器集成 dry-run，不是 P2-C 正式 PASS。**

## 9. 下一步

G1 正式验收已通过。补充批次与正式验收记录：

```text
docs/P2_G1_SUPPLEMENT_REPORT.md
docs/P2_G1_ACCEPTANCE_RECORD.md
```

G2 仍需独立授权申请；G1 通过不自动授权 G2、JCS、Probe、CAS、Mock Transaction 或真实 Provider。

G2 只处理 R3 JCS，不自动继承 G1 授权，也不在 G2 顺手修改 Probe/CAS/事务。

## 10. 复核状态

| 项 | 值 |
|---|---|
| reviewer | 待指定 |
| review_status | `PENDING` |
| 本报告性质 | G1 专项报告，不是 P2 最终验证报告 |
