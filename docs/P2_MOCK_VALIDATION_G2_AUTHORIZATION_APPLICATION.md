# P2 Mock/静态验证整改 — G2 独立授权申请

> 日期：2026-11-18
> 状态：**G1 正式验收 PASS / CLOSED；G2 未授权；本文仅为授权申请，不包含执行、提交、tag 或远端推送。**
> 依据：
> - `docs/P2_MOCK_VALIDATION_REMEDIATION_PLAN.md`（G0 已批准，G2 仅处理 R3）
> - `docs/P2_G1_ACCEPTANCE_RECORD.md`（G1 PASS / CLOSED）
> - `docs/HANDOFF_G1_ACCEPTED_20261118.md`（下一步只能先提交 G2 独立授权申请）
> - `docs/REAL_PROVIDER_GATE_DESIGN_v1.md`（P1 冻结的 `sha256-jcs-v1` 规则）
> 范围：仅 **R3 — JCS 与 `sha256-jcs-v1` 整改**
> 不包含：R4 Probe、R5 CAS、R6 Mock 事务、R7 范围收窄、R8 正式重跑、G3～G6、`src/`、P1/P2 冻结设计、提交/tag/推送

## 0. 当前状态

| 项 | 状态 |
|---|---|
| G0 整改方案 | 已批准（2026-11-18） |
| G1 环境证据与记录持久化 | PASS / CLOSED |
| `G1_SUPPLEMENT` 正式批次 | VALID |
| 原 56 项 P2-C | 未重跑、未通过（G1 明确不重跑） |
| G2（R3 JCS） | **未授权，本文为申请** |
| G3（R4/R5/R6） | 未授权 |
| G4 / G4.5 / G5 / G6 | 未授权 |
| P1/P2 冻结设计 | 保持不变 |
| 真实 Provider / 网络 / 凭据 | 未授权 |

G1 的结论只证明证据记录器、实际测试进程环境证据、两阶段落盘与只读核算达标；不证明 Provider Contract、真实 Provider 或 56 项 P2-C 已通过。G1 通过不自动继承任何后续授权。

## 1. 申请目的

申请获得 **G2 阶段独立执行授权**：只整改 test-only JCS 规范化器及其固定向量/差分测试，使 `sha256-jcs-v1` 在测试侧具备可复核的合规性证据。

G2 的成功定义是：

> 测试侧 JCS 规范化器的输入、规范化过程与 SHA-256 结果，与 P1 冻结规则和独立固定向量一致；非法输入被明确拒绝。

G2 **不是** P2-C 验收，**不重跑**正式批次，**不修改**生产代码，**不宣称** Provider Contract 已验证。

## 2. 问题背景（R3）

P1 冻结的 `sha256-jcs-v1` 要求 RFC 8785 JCS。当前 `tests/p2-contract/harness.mjs` 的 `canonicalJson()` 仅做：

```js
Object.keys(value).sort()
JSON.stringify(...)
```

这不能证明：

- 数字边界与非法数字（NaN、Infinity、超安全整数）处理正确；
- 孤立代理项被拒绝；
- 字符串转义符合 JCS；
- 缺失 / 显式 `null` / 显式默认值语义不被合并；
- `arguments` 以字符串再包 JSON 时被拒绝；
- 与 P1 冻结实现兼容。

因此 C-06、C-07、C-21、C-37、C-40、C-47 的当前 PASS **不能**作为 `payload_hash` 兼容性证据。

## 3. G2 允许范围

### 3.1 R3 合规目标

`sha256-jcs-v1` 的 canonical JSON 必须满足 P1 冻结规则：

| 项 | 规则 |
|---|---|
| 序列化基线 | RFC 8785 JCS |
| 字段集合 | 仅 `tool_name`、`arguments`、`tool_schema_version`；不加入 Provider、模型、时间等非语义元数据 |
| 字段排序 | 对象键按 UTF-16 code unit 排序；数组保持原顺序 |
| 字符串编码 | JCS 转义，输出 UTF-8；不做 Unicode 归一化；孤立代理项拒绝 |
| 数字表示 | ECMAScript Number 序列化；NaN、Infinity 拒绝；超出 IEEE-754 安全整数的值必须由 Schema 约束为字符串或拒绝 |
| 空值与缺省 | 不补默认值；字段缺失、显式 `null`、显式默认值视为不同语义；必填校验在哈希前完成 |
| `arguments` 形态 | 必须是已解析的 JSON 对象；不接受“字符串里再包 JSON” |
| Schema 版本 | `tool_schema_version` 必填并参与 hash；缺失时拒绝 |
| 哈希输出 | SHA-256 小写十六进制；算法标识仍为 `sha256-jcs-v1` |
| 算法升级 | 不得为通过测试而静默改算法或改标识；发现实现无法满足时停止并报告 |

缺失 / `null` / 默认值必须分两层理解：

1. **必需信封字段**（`tool_name`、`arguments`、`tool_schema_version`）：缺失时在哈希前拒绝；不得把缺失字段当作 `null` 或默认值补齐。`tool_schema_version` 缺失必须拒绝。
2. **`arguments` 内部可选属性**：在 Schema 允许的前提下，缺失、显式 `null`、显式默认值必须保留不同的 JSON 语义，不得在规范化前被默认值填充合并。测试不得要求一个非法 payload（例如缺失信封字段）必须产生 hash。

**“接入一个名字叫 JCS 的库”不等于通过。** 验收依据是固定向量、非法输入拒绝和独立参考实现差分，不是库名、也不是实现自我一致。

### 3.2 固定向量

允许新增固定输入 + 固定预期 canonical 输出 + 固定预期 SHA-256 的测试向量，至少覆盖：

1. 对象键按 UTF-16 code unit 排序；数组保持原顺序；
2. UTF-8 输出；控制字符、引号、反斜杠、非 ASCII 字符的 JCS 转义；
3. 数字：安全整数、超安全整数、浮点表示、`-0`、NaN、Infinity；
4. 孤立高/低代理项拒绝；
5. `arguments` 内部可选属性的缺失、显式 `null`、显式默认值三者不合并；信封字段（`tool_name` / `arguments` / `tool_schema_version`）缺失时拒绝；
6. `arguments` 为字符串再包 JSON 时拒绝；
7. `tool_name`、`arguments`、`tool_schema_version` 三者任一变化都改变 hash；
8. `tool_schema_version` 缺失时拒绝；
9. 嵌套对象/数组的排序与转义；
10. Schema 版本升级后，历史记录按写入时算法/版本解释，不静默重算或复活。

预期 canonical 输出与预期 SHA-256 必须**在测试执行前确定**，来自独立固定值（如 RFC 8785 测试向量、独立参考实现产物），不得由被测实现现场生成后回填。

历史算法兼容测试的证明范围仅限 test-only fixture 层：

- 使用固定历史记录 fixture；
- 固定记录写入时的算法标识和 digest；
- 模拟新 Schema 版本出现；
- 验证旧记录的算法标识和 digest 不被测试侧逻辑静默改写；
- 验证不支持历史算法时不伪造兼容结果。

不得为完成该测试修改 `TurnState`、持久化状态机或历史记录恢复逻辑。若现有 test-only 模型无法证明某个历史恢复行为，应明确标为 `NOT_VERIFIED`，留给后续阶段，不得扩张 G2。

### 3.3 差分测试

允许新增差分测试：对同一组 fixture，将测试侧实现与**独立参考实现**比较 canonical 输出与 hash。

强制要求：

1. 参考实现不得 import、调用或复用被测实现；
2. 参考实现必须是独立编写的第二实现，或经审定的固定产物；
3. 差分结果为 0 才可声明一致；
4. 测试与被测实现共用同一套错误逻辑时，该用例只能记 `NOT_VERIFIED`，不得记 PASS。

### 3.4 受影响用例

| 用例 | 当前用途 | G2 允许的改动 |
|---|---|---|
| P2-C-06 | 同 payload 幂等 | 使用合规 JCS；增加数字/转义 fixture |
| P2-C-07 | 同身份不同 payload 冲突 | 使用合规 JCS；增加缺失/null 差异 |
| P2-C-21 | Schema Snapshot 解析 | 使用合规 JCS；校验 digest 可复现 |
| P2-C-37 | Schema Snapshot digest | 使用固定向量，不只匹配 `^sha256-jcs-v1:` |
| P2-C-40 | DeepSeek `parameter_profile_hash` | 使用固定向量；明确非敏感 |
| P2-C-47 | 键顺序不同仍幂等 | 使用合规 JCS；增加数组/嵌套对象 |

允许为上述 6 项补充/替换 **JCS 相关** fixture 与断言；不得借机改变其他行为断言、状态机或 Mock 模型。

### 3.5 结果语义

G2 必须沿用 G1 的双层记录，避免出现可被误读为 P2-C 正式 PASS 的记录。

| 批次类型 | `run_purpose` | `result` | `verification_status` | 允许声明 |
|---|---|---|---|---|
| JCS 固定向量/差分/非法输入自测 | `G2_JCS_SELFTEST` | PASS/FAIL | VERIFIED / NOT_VERIFIED（仅限 test-only 实现） | 测试侧 JCS 实现符合固定向量 |
| 受影响 6 项集成 dry-run（可选） | `G2_DRYRUN` | BLOCKED | NOT_VERIFIED | 仅证明记录器集成，不构成 P2-C 验收 |
| 正式批次 | `G5_FORMAL` | — | — | G2 不允许 |

#### 3.5.1 `G2_JCS_SELFTEST` 字段语义

| 字段 | G2_JCS_SELFTEST 语义 |
|---|---|
| `observed_test_outcome` | 实际自测结果：`PASS` / `FAIL` |
| `recording_status` | 证据记录状态：`PASS` / `FAIL` |
| `result` | test-only JCS 自测结果：`PASS` / `FAIL` |
| `verification_status` | 仅表示 test-only JCS 验证状态：`VERIFIED` / `NOT_VERIFIED` |
| `claim_scope` | 固定为 `test_only_jcs_implementation` |
| `formal_acceptance` | `false` |

强制执行：

1. JCS 自测使用独立 `case_id`（如 `G2-JCS-01`），不得冒用 `P2-C-06`、`P2-C-07`、`P2-C-21`、`P2-C-37`、`P2-C-40`、`P2-C-47` 等正式用例 ID。
2. `G2_DRYRUN` 的六项受影响用例继续为 `BLOCKED / NOT_VERIFIED`。
3. `G2_JCS_SELFTEST` 的 PASS 不得被统计为 P2-C PASS，也不得混入 56 项统计。
4. `G2_JCS_SELFTEST` 与 `G2_DRYRUN` 分别执行时，必须使用不同的 `run_id` 和证据目录。
5. `claim_scope=test_only_jcs_implementation` 只能用于 `G2_JCS_SELFTEST`，不得用于任何 P2-C 用例记录。

## 4. 需批准的技术决策

R3 允许“实现或引入经审定的 JCS 规范化器”。两种实现路径需要明确批准其一：

| 方案 | 内容 | 代价 | 建议 |
|---|---|---|---|
| **A. 自包含 test-only 实现（推荐）** | 在 `tests/p2-contract/` 内独立实现 JCS，并另写独立参考实现做差分 | 不新增依赖、不改 `package.json`/lockfile | ✅ 推荐 |
| B. 引入外部 JCS 库 | 新增 npm 依赖作为被测实现或参考实现 | 必须修改 `package.json` / `package-lock.json`，G1 禁止项，需单独授权 | 不推荐 |

若批准方案 B，必须同时批准：

- 依赖名称、版本、来源与完整性校验；
- 该依赖不进入生产代码，只在 test-only 使用；
- 参考实现仍不得与被测实现同源。

未获明确批准前，默认按方案 A 执行，且不得修改 `package.json` / `package-lock.json`。

## 5. 允许修改的文件

仅限 test-only 文件与 G2 报告：

| 文件 | 用途 |
|---|---|
| `tests/p2-contract/harness.mjs` | JCS 规范化器、`payloadHash()`、`schemaSnapshot()`、`deepSeekEvidence()` 的 hash 路径统一；G2 `run_purpose` 处理 |
| `tests/p2-contract/contract.test.mjs` | 仅 C-06/07/21/37/40/47 的 JCS fixture 与断言 |
| `tests/p2-contract/static/scan.test.mjs` | 仅在涉及 JCS 静态声明且确有必要时 |
| `tests/p2-contract/jcs.test.mjs` | 新增：固定向量、非法输入、差分测试 |
| `tests/p2-contract/jcs-reference.mjs` | 新增：独立参考实现（不得调用被测实现） |
| `tests/p2-contract/preflight.mjs` | 新增 `G2_JCS_SELFTEST` / `G2_DRYRUN` 的 `run_purpose` 允许值 |
| `tests/p2-contract/case-metadata.mjs` | 更新受影响用例的 `limitations` 文本（不改变断言） |
| `tests/p2-contract/supplement.test.mjs` | 仅在需要复用时，按 G2 身份运行；不得改动 G1 断言语义 |
| `docs/validation/P2_G2_JCS_REPORT.md` | G2 执行后新增的专项报告 |

不得修改：

| 路径 | 原因 |
|---|---|
| `src/**` | 生产代码不在 G2 |
| `docs/P2_PROVIDER_CONTRACT_DESIGN.md` | P2 冻结设计 |
| `docs/REAL_PROVIDER_GATE_DESIGN_v1.md` | P1 冻结设计 |
| `docs/P1_*.md`、`docs/P2_PROVIDER_CONTRACT_FREEZE*.md` | 冻结基线 |
| `package.json` / `package-lock.json` | 除方案 B 获批外 |
| G1 已验收证据与 `docs/validation/P2_G1_*` | 不可改写、不可嫁接 |
| 其他非 JCS 测试 | 不在 R3 范围 |

## 6. G2 允许执行

1. 修改 §5 白名单内的 test-only 文件；
2. 实现/接入 JCS 规范化器，统一 `payloadHash()`、`schemaSnapshot()`、`deepSeekEvidence()` 的 hash 生成路径；
3. 新增固定向量、非法输入拒绝测试和独立差分测试；
4. 更新受影响 6 项的 JCS 相关 fixture 与断言；
5. 使用 G1 已验收的证据基础设施，以 `G2_JCS_SELFTEST` 身份运行 JCS 自测；
6. （可选）以 `G2_DRYRUN` 身份运行受影响 6 项的记录器集成，`result=BLOCKED`、`verification_status=NOT_VERIFIED`；
7. 生成 G2 专项报告，列出：改动文件、固定向量结果、非法输入结果、差分结果、证据路径、未解决问题、边界声明；
8. 复用只读核算器验证 G2 批次证据完整性。

## 7. G2 禁止执行

- 不修改 R4 Probe、R5 CAS、R6 Mock 事务；
- 不修改 `CircuitBreaker`、`TurnState`、Mock Transaction 行为；
- 不补 C-44/C-45/C-52/C-53/C-56；
- 不修改 `src/` 或生产 Provider/Adapter/ModelRouter；
- 不修改 P1/P2 冻结设计；
- 不改算法标识，不引入 `sha256-jcs-v2` 作为通行捷径；
- 不把“自测 56 项全绿”表述为 P2-C 通过；
- 不运行 G5 正式批次；
- 不重跑原 56 项正式统计；
- 不修改 G1 已验收证据，不把 G1 环境证据嫁接到 G2 批次；
- 不使用真实 Ollama/DeepSeek、真实网络、真实凭据；
- 不做真实 SIGKILL / DB 事务验证；
- 不启动 G3～G6；
- 不提交、不打 tag、不推送（G4.5 才处理 test-only 提交授权）。

## 8. 退出条件

G2 完成必须同时满足：

1. 固定向量全部 PASS，预期 canonical 输出与预期 SHA-256 均来自独立固定值；
2. 非法输入全部明确拒绝：孤立代理项、NaN、Infinity、超安全整数、缺失 `tool_schema_version`、`arguments` 为字符串、缺字段与显式 `null` 被区分；
3. 与独立参考实现差分结果为 0，参考实现未调用被测实现；
4. 同一 payload 不同键顺序 hash 相同；数组顺序变化 hash 不同；
5. `tool_name`、`arguments`、`tool_schema_version` 任一变化都改变 hash；
6. Schema 版本升级不静默重算历史记录（仅在 test-only fixture 层证明；涉及 `TurnState`/持久化状态机的行为若无法证明，标 `NOT_VERIFIED`）；
7. `payloadHash()`、`schemaSnapshot()`、`deepSeekEvidence()` 使用同一规范化器与同一组 fixture；
8. 记录身份绑定完整：`run_id` / `run_purpose` / `formal_acceptance=false` / `test_commit` / `design_sha256` 均来自 preflight；
9. 证据批次通过只读核算（`VALID`），无记录错误；
10. `npm test`、`npm run test:docs`、`npm run arch:lint` 通过；
11. `git diff` 仅限 §5 白名单；
12. G2 报告明确写出：
    - 只验证 test-only JCS 实现，不验证生产实现；
    - G2 PASS 不等于 P2-C 通过；
    - R4/R5/R6、真实 Provider、正式批次仍未授权。

## 9. 预期证据

证据根目录放在 Git 工作树之外：

```text
<external-evidence-root>/p2-g2-jcs-<utc-timestamp>/
  preflight.json
  cases.jsonl
  recording-receipts.jsonl
  batch-result.json
  environment-evidence.json
  evidence-reconciliation.json
  hashes.sha256
  diff-stat.txt
  G2_REPORT.md
```

`preflight.json` 字段沿用 G1 规范，`run_purpose` 为 `G2_JCS_SELFTEST` 或 `G2_DRYRUN`，`formal_acceptance=false`。

证据持久化沿用 G1 已验收协议，不引入第二套协议：

- 用例记录：`cases.jsonl`（append-only，先 PENDING，fsync 后写 receipt）；
- receipt：`recording-receipts.jsonl`（一行一个 `recording_receipt`，按 `case_id` 唯一）；
- 批次完成标记：`batch-result.json`；
- 只读核算：`evidence-reconciliation.json`。

若执行差分测试日志，必须保留参考实现来源说明与固定向量出处。

## 10. 风险与控制

| 风险 | 控制 |
|---|---|
| 为实现“合规”而静默改算法标识 | 算法标识冻结为 `sha256-jcs-v1`；不满足时停止并报告 |
| 用被测实现自产预期值自证 | 固定向量来自独立固定值；差分参考实现不得调用被测实现 |
| 借 JCS 整改顺手改其他断言 | 文件白名单；仅 6 项 JCS 相关 fixture；`git diff` 审核 |
| G2 结果被误读为 P2-C 通过 | `G2_DRYRUN` 强制 `BLOCKED/NOT_VERIFIED`；报告边界声明；`claim_scope` 限定 test-only |
| 引入依赖扩大攻击面/改变锁文件 | 默认方案 A；方案 B 需单独授权并锁定版本 |
| 重算历史记录、复活旧调用 | 固定“按写入时算法/版本解释”；向量覆盖版本升级 |
| 改 G1 证据或嫁接环境证据 | G1 证据只读；G2 使用新 `run_id` |
| 把自测通过写成 56 项 PASS | 报告模板硬性要求；G2 不重跑正式批次 |
| 在脏工作树上生成“正式”证据 | `formal_acceptance=false`；G5 才要求 clean commit |

## 11. 授权申请

| 项 | 内容 |
|---|---|
| 申请阶段 | G2 |
| 申请范围 | R3 JCS 与 `sha256-jcs-v1`（固定向量、非法输入、差分测试） |
| 实现路径 | ☐ 方案 A 自包含 test-only 实现（推荐）　☐ 方案 B 引入外部库（需同时批准依赖） |
| 申请执行 | test-only 修改 + `G2_JCS_SELFTEST` 自测；可选一次 `G2_DRYRUN`（6 项，BLOCKED） |
| 是否包含提交 | 否 |
| 是否包含 G5 正式重跑 | 否 |
| 是否包含 R4/R5/R6 | 否 |
| 是否包含生产代码 | 否 |
| 是否包含真实 Provider/网络/SIGKILL | 否 |
| 是否可统计为 P2-C 正式 PASS | 否 |
| 申请人 | |
| 申请日期 | |
| 批准决定 | ☐ 批准　☐ 有条件批准　☐ 不批准 |
| 批准人 | |
| 批准日期 | |
| 条件/保留意见 | |

未获得书面批准前：

- 不修改 `tests/p2-contract/` 中的 JCS 实现与 fixture；
- 不新增 `jcs.test.mjs` / `jcs-reference.mjs`；
- 不运行 `G2_JCS_SELFTEST` / `G2_DRYRUN`；
- 不提交、不打 tag、不推送。

## 12. G2 授权决定与执行记录

### 12.1 授权决定（2026-11-18）

**G2 有条件批准。**

| 项 | 决定 |
|---|---|
| G2 阶段 | R3 JCS |
| 实现路径 | 方案 A：自包含 test-only 实现 |
| 外部 npm 依赖 | 不批准 |
| 固定向量 | 允许 |
| 独立参考实现 | 允许 |
| 非法输入测试 | 允许 |
| C-06/07/21/37/40/47 JCS 相关修改 | 允许 |
| `G2_JCS_SELFTEST` | 允许 |
| `G2_DRYRUN` | 可选，六项，`BLOCKED / NOT_VERIFIED` |
| G5 正式批次 | 不允许 |

### 12.2 强制条件（四项）

**条件一：区分 JCS 自测结果与 P2-C 正式结果**

- `G2_JCS_SELFTEST` 字段语义按 §3.5.1 执行；
- JCS 自测使用独立 `case_id`，不冒用 P2-C 正式用例 ID；
- `G2_DRYRUN` 六项继续 `BLOCKED / NOT_VERIFIED`；
- G2 自测 PASS 不得统计为 P2-C PASS；
- 两种批次分别执行时使用不同 `run_id` 与证据目录。

**条件二：修正缺失、`null`、默认值的测试语义**

- 必需信封字段缺失时在哈希前拒绝，不得补成 `null` 或默认值；
- `arguments` 内部可选属性在 Schema 允许前提下保留缺失 / `null` / 默认值差异；
- `tool_schema_version` 缺失必须拒绝；
- 不得要求非法 payload 产生 hash。

**条件三：明确历史算法兼容测试的证明范围**

- 只使用固定历史 fixture 证明算法标识与 digest 不被测试侧逻辑静默改写；
- 不得修改 `TurnState`、持久化状态机或历史记录恢复逻辑；
- 无法在 test-only 模型证明的历史恢复行为标 `NOT_VERIFIED`，留给后续阶段。

**条件四：统一 receipt 证据目录约定**

- 沿用 G1 已验收的 `recording-receipts.jsonl`，不引入 `receipts/` 目录或第二套协议；
- receipt 格式、唯一性、批次绑定与核算规则与 G1 一致；
- 只读核算器必须支持 G2 批次身份。

### 12.3 执行白名单

批准 §5 所列文件范围：

- `tests/p2-contract/harness.mjs`
- `tests/p2-contract/contract.test.mjs`
- `tests/p2-contract/static/scan.test.mjs`（仅确有必要时）
- `tests/p2-contract/jcs.test.mjs`
- `tests/p2-contract/jcs-reference.mjs`
- `tests/p2-contract/preflight.mjs`
- `tests/p2-contract/case-metadata.mjs`
- `tests/p2-contract/supplement.test.mjs`（仅身份兼容，不改变 G1 断言语义）
- `docs/validation/P2_G2_JCS_REPORT.md`

执行约束：

1. 参考实现不得 import 或调用被测实现。
2. 固定向量的 canonical 输出和 SHA-256 必须在测试执行前确定。
3. 不能用被测实现生成预期值后回填 fixture。
4. 规范化器必须拒绝不符合约定 JSON 数据模型的输入，不能把 `undefined`、`NaN`、`Infinity` 等悄悄转成其他 JSON 值。
5. `payloadHash()`、`schemaSnapshot()`、`deepSeekEvidence()` 必须使用同一规范化规则，但各自的语义输入结构不能混淆。
6. 原有 G1 证据和报告只读，不得重新生成或嫁接。
7. 执行期间若发现 P1 冻结规则与预期实现无法兼容，立即停止并报告，不得修改算法标识或自行改变 P1 规则。

### 12.4 仍不授权的工作

| 工作 | 状态 |
|---|---|
| R4 Probe | 未授权 |
| R5 CAS | 未授权 |
| R6 Mock Transaction | 未授权 |
| R7 范围收窄 | 未授权 |
| R8 正式重跑 | 未授权 |
| G3～G6 | 未授权 |
| `src/**` 生产代码 | 不允许修改 |
| P1/P2 冻结设计 | 不允许修改 |
| `package.json` / `package-lock.json` | 不允许修改 |
| 真实 Ollama / DeepSeek / 网络 | 未授权 |
| 真实凭据 | 未授权 |
| SIGKILL / 真实 DB 事务验证 | 未授权 |
| Git commit / tag / push | 不授权 |

### 12.5 执行记录

| 项 | 值 |
|---|---|
| 执行状态 | **PASS / CLOSED（2026-11-18）** |
| `run_id`（自测，补充批次） | `p2-g2_jcs_selftest-2026-11-18T13-31-49-500Z-8721b4` |
| `run_id`（dry-run，补充批次） | `p2-g2_dryrun-2026-11-18T13-31-53-715Z-f720da` |
| `run_id`（补强自测） | `p2-g2_jcs_selftest-2026-11-18T14-10-27-294Z-4eb83d` |
| `run_id`（补强 dry-run） | `p2-g2_dryrun-2026-11-18T14-10-30-704Z-f80cbc` |
| `run_purpose` | `G2_JCS_SELFTEST` / `G2_DRYRUN` |
| `formal_acceptance` | `false` |
| 固定向量 | 7/7 PASS（canonical 与 SHA-256 全部匹配） |
| 非法输入 | 全部明确拒绝（undefined/NaN/Infinity/孤立代理项/BigInt/非纯对象/稀疏数组/循环引用等） |
| 差分结果 | 0 |
| 六项 dry-run | 6/6 observed PASS；`BLOCKED / NOT_VERIFIED` 6/6 |
| J-01～J-05 补强 | getter/setter、非枚举、Symbol、数组额外属性/accessor/显式 undefined 均拒绝；literal canonical、NFC/NFD、键转义通过 |
| 补强自测 | 14/14 PASS |
| 补强 dry-run | 6/6 observed PASS；`BLOCKED / NOT_VERIFIED` 6/6 |
| 补强 manifest | `sha256:4c239620de7299852d6f9bac17388c8d6130e79f84e0e67b93936d304fa4dfd5` |
| 证据核算 | 原补充批次与 J-01～J-05 补强批次均 `VALID`，0 errors |
| 目录 fsync | `batch_result=true`、`evidence_directory=true`（两个补充批次） |
| runner 退出码 | 0 / 0（`exit-code.txt`） |
| 证据目录（原生） | `/root/p2-evidence/p2-g2-jcs-selftest-linux-20261118T133146Z/`、`/root/p2-evidence/p2-g2-dryrun-linux-20261118T133152Z/` |
| 补强证据目录（原生） | `/root/p2-evidence/p2-g2-jcs-selftest-linux-20261118T141026Z/`、`/root/p2-evidence/p2-g2-dryrun-linux-20261118T141030Z/` |
| 证据目录（交付副本） | `artifacts/p2-g2-jcs-selftest-linux-20261118T133146Z/`、`artifacts/p2-g2-dryrun-linux-20261118T133152Z/`、`artifacts/p2-g2-jcs-selftest-linux-20261118T141026Z/`、`artifacts/p2-g2-dryrun-linux-20261118T141030Z/` |
| 历史批次（不计入） | Windows 批次 `evidence_directory=false`，保留未删除 |
| 专项报告 | `docs/validation/P2_G2_JCS_REPORT.md` |
| 全量回归 | `npm test` 622/622；`test:docs` 21/21；`arch:lint` PASS；记录器自测 17/17 |
| 证据工具补充（需复核） | `tests/p2-contract/run-jcs.mjs`（编排）、`tests/p2-contract/verify-evidence.mjs`（G2 身份支持） |
| 验收记录 | `docs/P2_G2_ACCEPTANCE_RECORD.md` |
| reviewer | 项目负责人 |
| review_status | `ACCEPTED` |

G2 完成不自动授权 G3。G3 需独立授权申请。
