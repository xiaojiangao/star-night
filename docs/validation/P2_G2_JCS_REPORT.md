# P2 Mock/静态验证整改 — G2 JCS 整改与自测报告

> 日期：2026-11-18
> 分支：`m0a-runtime`
> 阶段：G2（仅 R3 — JCS 与 `sha256-jcs-v1`）
> 授权：G2 有条件批准（2026-11-18），实现路径方案 A：自包含 test-only 实现
> 状态：**G2 PASS / CLOSED（2026-11-18）；正式验收记录见 `docs/P2_G2_ACCEPTANCE_RECORD.md`；G2 完成不自动授权 G3**
> 边界：本报告只证明 test-only JCS 实现符合固定向量与独立差分，不证明生产 Provider 实现，不构成 P2-C 通过。

## 1. 结论摘要

| 项 | 结果 |
|---|---|
| `G2_JCS_SELFTEST`（补强批次） | 14/14 PASS（原 8 项 + J-01～J-06 新增 6 项） |
| JCS 固定向量 | 原 V1–V7 全部匹配；新增 NFC/NFD 与键转义固定向量全部匹配 |
| 非法输入拒绝 | 原有非法输入 + getter/setter、非枚举属性、Symbol 属性、数组额外属性/accessor/非规范索引、数组显式 undefined 全部拒绝 |
| 独立参考实现差分 | 0（补强后两套实现分别拒绝属性边界输入） |
| 受影响 6 项 `G2_DRYRUN`（补强批次） | observed PASS 6/6；`result=BLOCKED`、`verification_status=NOT_VERIFIED` 6/6 |
| 证据核算 | 两个批次均 `VALID`，0 errors |
| 目录 fsync | `batch_result=true`、`evidence_directory=true`（两个批次） |
| runner 实际退出码 | 0 / 0（`exit-code.txt` 已保留） |
| 记录器自测 | 17/17 PASS（G1 语义保持） |
| 全量回归 | `npm test` 622/622；`test:docs` 21/21；`arch:lint` PASS |

明确不成立的结论：

- `G2_JCS_SELFTEST` PASS **不是** P2-C PASS；
- `G2_DRYRUN` 的 observed PASS **不是**正式验收；
- 生产 Provider、Adapter、ModelRouter 的 JCS 实现**未验证**；
- `TurnState`、持久化状态机与历史恢复**未验证**；
- 真实 Provider、真实网络、真实数据库事务**未验证**。

## 2. 批次身份（补充批次，2026-11-18）

> 本节批次在 WSL2 Ubuntu 原生文件系统（ext4）上重新执行，替代此前 Windows 批次。Windows 批次保留为历史证据，不计入验收；实现、固定向量与参考实现均未修改。

### 2.1 JCS 自测批次

```text
run_id: p2-g2_jcs_selftest-2026-11-18T13-31-49-500Z-8721b4
run_purpose: G2_JCS_SELFTEST
formal_acceptance: false
test_commit: 3f5d8f6a70892710104a236c2022a5d6ff014059
test_files_manifest_sha256: sha256:da7d5d08d9f2ed1ef874258b8df1b5bc82bd704197187101b3af43bab1d3ed8e
design_sha256: sha256:4c63d783ea9393e01a8a0fec155ecd4adba650c17c135ac92d4caec2fa2d407e
cases: 8
receipts: 8
receipt_root_sha256: sha256:4f2341eacf81278a38ffb740c2998161517dfa02dd1dbd241bee23a22bb7c0f8
environment_evidence_sha256: sha256:9f5e50cfd888653a1fe14e6dcf869154a9d87c34a0104ea7c8690e84d282d046
runner_exit_code: 0
fsync_evidence:
  batch_result: true
  evidence_directory: true
reconciliation: VALID
```

### 2.2 六项 dry-run 批次

```text
run_id: p2-g2_dryrun-2026-11-18T13-31-53-715Z-f720da
run_purpose: G2_DRYRUN
formal_acceptance: false
test_commit: 3f5d8f6a70892710104a236c2022a5d6ff014059
test_files_manifest_sha256: sha256:da7d5d08d9f2ed1ef874258b8df1b5bc82bd704197187101b3af43bab1d3ed8e
design_sha256: sha256:4c63d783ea9393e01a8a0fec155ecd4adba650c17c135ac92d4caec2fa2d407e
cases: 6
receipts: 6
receipt_root_sha256: sha256:b9693bc4a5abe3a34cbfade72d0ad1f6355f42a76846e5a9a2b6419fe3bf20c7
environment_evidence_sha256: sha256:9f5e50cfd888653a1fe14e6dcf869154a9d87c34a0104ea7c8690e84d282d046
runner_exit_code: 0
fsync_evidence:
  batch_result: true
  evidence_directory: true
reconciliation: VALID
```

### 2.3 历史批次（Windows，保留不计入验收）

| 批次 | `run_id` | `evidence_directory` | 核算 | 处理 |
|---|---|---|---|---|
| JCS 自测 | `p2-g2_jcs_selftest-2026-11-18T12-49-49-653Z-2e6358` | false | VALID（仅核算器规则） | 保留，不计入验收 |
| 六项 dry-run | `p2-g2_dryrun-2026-11-18T12-49-52-594Z-e8d5dc` | false | VALID（仅核算器规则） | 保留，不计入验收 |

两批补充批次使用不同 `run_id` 与不同证据目录；`test_commit` 为当前 HEAD，`git_dirty=true`（G2 变更未提交，按授权不提交）。设计文件哈希与测试文件 manifest 与实现版本一致。

### 2.4 G2 补强批次（J-01～J-05）

> 原始 Linux 批次保留为历史证据，不被覆盖。本节是补强后的新批次，仅证明 J-01～J-05 与回归结果。

```text
JCS 自测（补强）
run_id: p2-g2_jcs_selftest-2026-11-18T14-10-27-294Z-4eb83d
run_purpose: G2_JCS_SELFTEST
test_commit: 3f5d8f6a70892710104a236c2022a5d6ff014059
git_dirty: true
test_files_manifest_sha256: sha256:4c239620de7299852d6f9bac17388c8d6130e79f84e0e67b93936d304fa4dfd5
cases: 14 / receipts: 14
receipt_root_sha256: sha256:b16ab1df700fea3d1ad280f09d4293707d02c1559bcfa3a92402cb1df4efb8ee
fsync_evidence: batch_result=true, evidence_directory=true
runner_exit_code: 0
reconciliation: VALID

六项 dry-run（补强）
run_id: p2-g2_dryrun-2026-11-18T14-10-30-704Z-f80cbc
run_purpose: G2_DRYRUN
test_commit: 3f5d8f6a70892710104a236c2022a5d6ff014059
git_dirty: true
test_files_manifest_sha256: sha256:4c239620de7299852d6f9bac17388c8d6130e79f84e0e67b93936d304fa4dfd5
cases: 6 / receipts: 6
receipt_root_sha256: sha256:4266d4ded1c26f9cc285ff36779d85ca3285201c6c749299330787ff8e251d87
fsync_evidence: batch_result=true, evidence_directory=true
runner_exit_code: 0
reconciliation: VALID
```

补强批次的身份说明：

- `test_commit=3f5d8f6` 只表示测试执行时的 Git HEAD 基线；
- `git_dirty=true` 表示执行时工作区存在未提交变更；
- `test_files_manifest_sha256` 才是本次实际测试文件内容的身份；
- 不得把补强结果描述成 `3f5d8f6` 这个干净提交自身已经通过验证。

## 3. 改动文件

| 文件 | 改动 |
|---|---|
| `tests/p2-contract/harness.mjs` | 严格 JCS `canonicalJson()`；新增 `jcsDigest()`；`payloadHash()` 信封与安全整数校验；`historicalHashDecision()`；`deepSeekEvidence()` 真实参数摘要；G2 `run_purpose` 结果语义；J-01/J-02 描述符优先的对象/数组属性边界检查 |
| `tests/p2-contract/preflight.mjs` | `run_purpose` 允许 `G2_JCS_SELFTEST` / `G2_DRYRUN`（本轮未再修改） |
| `tests/p2-contract/jcs.test.mjs` | 14 项 JCS 自测：原 8 项 + J-01/J-02 属性边界、J-03 literal canonical、J-04 NFC/NFD、J-05 键转义、J-06 `Object.create(null)` |
| `tests/p2-contract/jcs-reference.mjs` | 独立参考实现（不 import 被测实现）；J-01/J-02 以独立代码路径实现同样的属性边界检查 |
| `tests/p2-contract/contract.test.mjs` | 仅 C-06/07/21/37/40/47 的 JCS fixture 与断言 |
| `tests/p2-contract/case-metadata.mjs` | 6 项 `limitations` 更新为 G2 后的准确表述 |
| `tests/p2-contract/run-jcs.mjs` | 新增：G2 证据批次编排（预飞、测试、batch-result、核算） |
| `tests/p2-contract/verify-evidence.mjs` | 只读核算器支持 G2 批次身份与结果语义 |
| `docs/P2_MOCK_VALIDATION_G2_AUTHORIZATION_APPLICATION.md` | 写入授权决定、四项强制条件与执行白名单 |
| `docs/validation/P2_G2_JCS_REPORT.md` | 本报告 |

G1 已验收证据、P1/P2 冻结设计、`src/`、`package.json` / `package-lock.json` 均未修改。

## 4. 固定向量

预期 canonical 输出与 SHA-256 在测试执行前独立确定；SHA-256 由测试框架之外的独立计算得到，未用被测实现生成后回填。

| # | 覆盖 | canonical（预期） | SHA-256（预期） |
|---|---|---|---|
| V1 | UTF-16 code unit 键排序（含 astral 字符） | `{"a":1,"😀":2,"\uE000":3}` | `8043baa23995777ba780997c1db8282dbe99a54db473636cd9ff149f37e4853e` |
| V2 | JCS 字符串转义 / UTF-8 / 不归一化 | `{"s":"\u0000\b\t\n\f\r\u001f\"\\/€\u2028"}` | `f7e87030acf4ac02a67b445628a88210a4841f2d57b04e6cb9f2d9a2198b9b3c` |
| V3 | ECMAScript 数字序列化边界（含 `-0`、`1e21`、`5e-324`、安全整数） | `{"n":[0,0,1,-1,1.5,1e+21,1e-7,5e-324,9007199254740991]}` | `4a0ddc72c83fe5735d164a92e52d3934114f7b0571ca5786f9205be6c2366bd6` |
| V4 | 嵌套对象排序、数组顺序保持 | `{"nested":{"a":null,"b":true},"z":[3,1,2]}` | `483bc0dd80a6c2cbde839a3ae4c6fc68a7f75f0f81393607ee99e51bc73a4c1b` |
| V5 | payload 信封 `tool_name` / `arguments` / `tool_schema_version` | `{"arguments":{"options":{"a":1,"b":2},"path":"A"},"tool_name":"file.read","tool_schema_version":"1"}` | `7ec8c3bdd3f311ff2a883e4e5838e780abc9bf2717334d80996b3a1335ee7f8f` |
| V6 | Schema Snapshot 可见定义摘要 | `{"description":"read","inputSchema":{"type":"object"},"name":"file.read"}` | `0a07f79ab752dc25345856186cd510aa04fbfa95359a48f99b09f12437ad5ca5` |
| V7 | DeepSeek 非敏感参数配置摘要 | `{"max_tokens":4096,"stream":false,"temperature":0,"top_p":1}` | `2843624c8827f2f0d21f2b2e51d06106e5b6dc89362c5534ff8a17482410a957` |

### 4.1 补强新增固定向量（J-04/J-05）

> canonical 文本中的控制字符与组合符以转义形式展示；实际输出为原始 UTF-8。

| # | 覆盖 | canonical（预期） | SHA-256（预期） |
|---|---|---|---|
| V8 | NFC 预组合形式 `é` | `{"x":"\u00E9"}` | `97f06f396a709c3a29824e1cc794eeb98e2d1a262d7d455439d286d42803f0fe` |
| V9 | NFD 基字符 + 组合符，不归一化 | `{"x":"e\u0301"}` | `35f78b22a07442667ba77286cd2cccc03ee4dba5431d5bf183a3d3984a99e5b2` |
| V10 | 对象键转义（引号、反斜杠、控制字符） | `{"a\"b":1,"c\\d":2,"e\u0001f":3}` | `b3189cdffa1a0966347e6de398965007b40562ee77aa76deae9146911b95916b` |

V8 与 V9 的 canonical 与 SHA-256 不同，直接证明不做 Unicode 归一化。

## 5. 非法输入与拒绝语义

| 输入 | 拒绝 code |
|---|---|
| `undefined`（顶层、对象属性、数组元素） | `JCS_UNSUPPORTED_TYPE` |
| `NaN` / `Infinity` / `-Infinity` | `JCS_NON_FINITE` |
| 孤立高/低代理项（值或键） | `JCS_LONE_SURROGATE` |
| `BigInt` / 函数 / `Symbol` | `JCS_UNSUPPORTED_TYPE` |
| `Date` / `Map` / 自定义类实例 | `JCS_UNSUPPORTED_TYPE` |
| 稀疏数组空洞 | `JCS_UNSUPPORTED_TYPE` |
| 循环引用 | `JCS_CYCLE` |
| 信封字段缺失 / 空字符串 | `TOOL_CALL_PAYLOAD_INVALID` |
| `arguments` 为字符串或数组 | `TOOL_CALL_ARGUMENTS` |
| `arguments` 内整数绝对值超过 `Number.MAX_SAFE_INTEGER` | `TOOL_CALL_PAYLOAD_INVALID` |
| 对象属性为 getter/setter | `JCS_UNSUPPORTED_TYPE` |
| 对象自有属性非枚举 | `JCS_UNSUPPORTED_TYPE` |
| 对象或数组带 Symbol 自有属性 | `JCS_UNSUPPORTED_TYPE` |
| 数组额外自有属性、非规范数字字符串索引 | `JCS_UNSUPPORTED_TYPE` |
| 数组索引为 accessor 或非枚举属性 | `JCS_UNSUPPORTED_TYPE` |
| 数组元素显式 `undefined`（非空洞） | `JCS_UNSUPPORTED_TYPE` |

属性边界检查在读取任何属性值之前完成：使用 `Object.getOwnPropertyDescriptors` / `getOwnPropertyDescriptor` 检查描述符，所有检查通过后才读取 `descriptor.value` 递归规范化。getter 不会被调用，测试中以调用计数断言为 0。普通对象与数组都覆盖了嵌套异常场景。**Proxy 不在本轮边界内**，报告只声明普通对象与数组的数据属性模型。

缺失 / `null` / 显式默认值按两层处理：

- 信封字段缺失直接拒绝，不补齐；
- `arguments` 内部可选属性保留三种不同语义，hash 两两不同。

## 6. 独立差分

`tests/p2-contract/jcs-reference.mjs` 是独立 test-only 参考实现，用于对 RFC 8785 规范化规则进行差分验证；它不是独立认证的 RFC 8785 实现，且与被测实现共享 ECMAScript 数字序列化原语。该模块不 import、不调用 `harness.mjs`，属性边界检查使用独立代码路径（`Reflect.ownKeys` + 逐键描述符）。

差分 fixture 覆盖：固定向量、Unicode 键、控制字符、数字边界、嵌套对象/数组、空对象、payload 信封。逐项比较 canonical 文本与 SHA-256，结果为 **0 差异**。

参考实现与被测实现均依赖运行时内置的数字序列化（ECMAScript Number::toString，RFC 8785 的规范基线）；排序、转义、类型校验与遍历逻辑为独立实现。

## 7. 三条 hash 路径

| 路径 | 使用 | 验证 |
|---|---|---|
| `payloadHash()` | `tool_name` + `arguments` + `tool_schema_version` | 等于对同一语义结构调用 `jcsDigest()` 的结果；固定 V5 |
| `schemaSnapshot()` | 工具可见定义 `name` / `description` / `inputSchema` | 等于 `jcsDigest(visible)`；固定 V6 |
| `deepSeekEvidence()` | 非敏感参数配置 | 等于 `jcsDigest(profile)`；固定 V7 |

三者共用同一 `canonicalJson()`，但输入结构各自独立，不混淆。补强批次增加 J-03 literal canonical 断言，三条路径的中间规范化文本均与固定预期完全一致（见 §4 的 V5–V7 对应文本）。

## 8. 四项强制条件落实

| 条件 | 落实 |
|---|---|
| 一、区分 JCS 自测与 P2-C 结果 | 自测 case_id 为 `G2-JCS-01`～`08`，不冒用 P2-C；`claim_scope=test_only_jcs_implementation`；`G2_JCS_SELFTEST` 可 PASS/VERIFIED；`G2_DRYRUN` 固定 BLOCKED/NOT_VERIFIED；两批次独立 `run_id` 与目录 |
| 二、缺失/null/默认值语义 | 信封字段缺失拒绝；`arguments` 可选属性保留差异；`tool_schema_version` 缺失拒绝；不要求非法 payload 产生 hash |
| 三、历史算法兼容证明范围 | 仅使用固定历史 fixture；验证算法标识与 digest 不被静默改写、不支持算法不伪造兼容；未修改 `TurnState`、持久化状态机或恢复逻辑；测试 `limitations` 明确标为未验证 |
| 四、统一 receipt 协议 | 沿用 `recording-receipts.jsonl`，无 `receipts/` 目录、无第二套协议；只读核算器支持 G2 批次身份 |
| 补强 J-01～J-05 | 两套实现分别实现对象/数组描述符边界；新增 literal canonical、NFC/NFD、键转义测试；补强批次 14/14 与 6/6 均通过，证据 VALID |

## 9. 证据与核算

正式证据（WSL2 原生文件系统，未跟踪）：

```text
/root/p2-evidence/p2-g2-jcs-selftest-linux-20261118T133146Z/
/root/p2-evidence/p2-g2-dryrun-linux-20261118T133152Z/
```

J-01～J-05 补强批次（新 `run_id`、新目录，不覆盖原批次）：

```text
/root/p2-evidence/p2-g2-jcs-selftest-linux-20261118T141026Z/
/root/p2-evidence/p2-g2-dryrun-linux-20261118T141030Z/
```

交付副本（Windows 可读，字节一致）：

```text
artifacts/p2-g2-jcs-selftest-linux-20261118T133146Z/
artifacts/p2-g2-dryrun-linux-20261118T133152Z/
artifacts/p2-g2-jcs-selftest-linux-20261118T141026Z/
artifacts/p2-g2-dryrun-linux-20261118T141030Z/
```

每个目录包含：`preflight.json`、`cases.jsonl`、`recording-receipts.jsonl`、`batch-result.json`、`batch-execution.log`、`environment-evidence.json`、`test-files-manifest-start.json`、`test-files-manifest-end.json`、`evidence-reconciliation.json`、`recorder-self-test.log`、`g2-run.log`、`hashes.sha256`、`exit-code.txt`、`SHA256SUMS.txt`。

交付副本已按 `SHA256SUMS.txt` 逐文件复核，全部匹配。

历史批次（Windows，保留不计入验收）：

```text
artifacts/p2-g2-jcs-selftest-final2-20261118T124949Z/   # evidence_directory=false
artifacts/p2-g2-dryrun-final-20261118T124952Z/          # evidence_directory=false
artifacts/p2-g2-jcs-selftest-final-20261118T124941Z/    # 首次 runner 尝试，无 batch-result
```

环境说明：

- 补充批次在 WSL2 Ubuntu 原生 ext4 文件系统执行，证据目录不在 `/mnt/c`；
- 执行前已实际调用目录 `fsync` 并成功；两个 `batch-result.json` 均记录 `evidence_directory=true`；
- `environment-evidence.json` 记录 `platform=linux`、`node=v26.7.0`、`isolation_status=not_required`、`env_clean_status=not_required`（纯进程内规范化，无网络、Provider 或子进程隔离需求）；
- 两个 runner 的实际 shell 退出码均为 0，已写入 `exit-code.txt`；
- G1 已验收批次的环境证据未被复用或嫁接。

## 10. 边界与未验证项

- 只验证 test-only JCS 实现，不验证生产 Provider 实现；
- 不构成 P2-C 通过，不改变原 56 项统计；
- `kernelReceipt` 是 Mock 决策辅助，不是生产数据库事务或 ToolCall 持久化实现；
- C-06/07/47 的通过只说明当前 Mock fixture 下的 hash 决策符合预期，不证明生产幂等、并发插入或事务原子性；
- 对象属性边界只覆盖普通对象与数组的数据属性模型；不识别或抵御 Proxy，不处理 `toJSON()`；
- `TurnState`、持久化状态机、真实历史记录恢复 → `NOT_VERIFIED`，留给后续阶段；
- R4 Probe、R5 CAS、R6 Mock 事务、R7、R8、G3～G6 未执行；
- 真实 Ollama / DeepSeek、真实网络、真实凭据、SIGKILL、真实 DB 事务未验证；
- 未执行 Git commit / tag / push。

## 11. 证据工具补充（需复核）

授权白名单中未单列以下两项，但强制条件四要求统一 receipt 协议并确保只读核算器支持 G2：

| 文件 | 原因 |
|---|---|
| `tests/p2-contract/run-jcs.mjs` | G2 批次编排（预飞 → 自测 → manifest → batch-result → 核算），复用 G1 协议，不引入新格式 |
| `tests/p2-contract/verify-evidence.mjs` | 只读核算器增加 G2 批次身份与结果语义支持；G1 分支保持原严格检查 |

两项均不修改被测实现语义，不进入 `src/`。

## 12. 复现

```bash
# 补充批次：证据目录必须在 WSL2 原生文件系统（不要用 /mnt/c）
wsl -d Ubuntu -e bash -lc 'cd "/mnt/d/AI workspace/startnight" && node tests/p2-contract/run-jcs.mjs --evidence-dir "$HOME/p2-evidence/<dir>" --purpose G2_JCS_SELFTEST'
wsl -d Ubuntu -e bash -lc 'cd "/mnt/d/AI workspace/startnight" && node tests/p2-contract/run-jcs.mjs --evidence-dir "$HOME/p2-evidence/<dir>" --purpose G2_DRYRUN'
node --no-warnings --test --test-concurrency=1 tests/p2-contract/evidence.test.mjs
npm test
npm run test:docs
npm run arch:lint
```

## 13. 一句话

**G2 的 test-only JCS 实现已通过固定向量、非法输入、对象/数组属性边界与独立差分验证，符合 P1 冻结的 `sha256-jcs-v1` 测试侧规则；J-01～J-05 补强批次在 Linux 原生文件系统完成目录 fsync，14/14 与 6/6 均 reconciliation=VALID、exit=0；生产实现与后续阶段仍未验证。**
