# P2 Mock/静态验证整改方案

> 日期：2026-11-18
> 状态：**G0 已批准（2026-11-18）；G1～G4.5、G5 未授权；未修改冻结设计。**
> 适用基线：P1 `provider-gate-p1-frozen` → `ceeed35`；P2 `provider-gate-p2-frozen` → `3861675`；P2 设计 v2.3.3 / `e4f1559`
> 当前阶段结论：**P2 设计已冻结；P2 Mock/静态执行已完成；P2 Mock/静态最终验收暂缓；真实 Provider 与 P3～P6 未授权。**

## 0.0 G0 批准记录

> 日期：2026-11-18
> 决定：**G0 整改方案评审通过，批准本方案为后续执行基线。**

批准范围：

- 方案 R1～R8 的问题分类与整改方向；
- G0～G6 门禁顺序，以及 G4.5 test-only 提交准备节点；
- 原 P1/P2 冻结设计不变；
- 一次整改、一次正式复验、一次验收的收口策略；
- 真实 Provider、真实网络、真实 SIGKILL 与 P3～P6 不属于本轮。

G0 未批准：

- G1～G4.5 的任何代码修改或提交；
- G5 正式重跑；
- 创建 tag 或推送远端；
- 修改 `src/`、生产 Provider 或冻结设计文件。

G1 独立授权申请：`docs/P2_MOCK_VALIDATION_G1_AUTHORIZATION_APPLICATION.md`（待批准；未批准前不得执行 G1）。

## 0. 最终文字评审结论

本轮只做验证证据收口，不重新设计 Provider，不重新打开 P1/P2 冻结设计，也不在本轮引入真实 Provider、真实网络或真实子进程崩溃测试。

### 0.1 统计口径

正式报告必须采用用例级 `verification_level` 统计：

```text
static: 14
mock:   42
total:  56
```

“static 文件 5 项 / mock 文件 51 项”只能作为测试文件组织说明，不能替代用例级统计，也不能用于最终验收结论。

### 0.2 本轮范围

- 只整改 `tests/p2-contract/`、验证报告和证据记录；
- 只做一次整改、一次复验、一次正式验收；
- 不新增 P2 设计问题；
- 不把 R7 的降级项强行补成 56/56 PASS；
- 完成本轮后结束 P2 Mock/静态验证阶段，后续真实环境验证另立门禁。

## 1. 目的与边界

本方案只解决一个问题：**把 P2 Mock/静态验证从“56 项都 PASS”整改为“测试模型、证据和声明范围都能支撑验收”的状态。**

本方案不改变：

- P1/P2 已冻结设计；
- `docs/P2_PROVIDER_CONTRACT_DESIGN.md`；
- P1 的 `sha256-jcs-v1`、ToolCall 身份、Claim、Approval、Locality 单调性等冻结契约；
- 生产 Provider/Adapter/ModelRouter 实现授权；
- 真实 Provider、真实网络、凭据和 P3～P6 授权。

本方案明确区分四个层级：

| 层级 | 证明什么 | 本次是否允许 |
|---|---|---|
| `static` | 设计文档/源码包含某约束 | 允许 |
| `mock` | 参考模型在指定输入下产生预期结果 | 允许 |
| `subprocess` | 真实进程退出、恢复、持久化 | 不允许，需独立授权 |
| `network` / `real_provider` | 真实网络出口、真实 Provider 行为 | 不允许，需独立授权 |

任何 Mock PASS 都不得外推为后两层结论。

## 2. 当前证据批次

| 批次 | run_id | 状态 | 处理方式 |
|---|---|---|---|
| 原始执行 | `p2-20261118-004439-r2` | 报告存在；原始 artifacts 不在 Git/当前机器 | 保留为历史批次，不修改、不拼接 |
| 独立复跑 | `p2-independent-20261118-r2` | 本机复跑 56/56；证据元数据有缺陷 | 保留为复核参考，不作为正式验收批次 |
| 整改后执行 | 待批准后生成，建议 `p2-remediation-<UTC timestamp>` | 未执行 | 唯一可用于整改后验收的批次 |

**规则：报告只能引用一个正式批次。** 不得把原始批次、独立复跑批次和整改批次的结果拼接成一份“56/56”报告。历史批次只能在附录中单独列示。

## 3. 问题分级与整改总表

| ID | 优先级 | 问题 | 影响用例 | 整改目标 |
|---|---|---|---|---|
| R1 | P0 | 批次身份、run_id、test_commit、报告与证据不一致 | 全部 56 项 | 一轮一报告、一 run_id、一套证据 |
| R2 | P0 | `recordCase()` 字段不完整、身份可被覆盖、缺目录静默跳过 | 全部 56 项 | 证据记录器强制完整、不可覆盖、缺失即失败 |
| R3 | P0 | `canonicalJson()` 不是 P1 冻结的 RFC 8785 JCS | C-06、C-07、C-21、C-37、C-40、C-47 | 与 `sha256-jcs-v1` 语义一致 |
| R4 | P0 | 过期 Probe 未清理时仍可能接受迟到成功 | C-52 | 覆盖过期租约、迟到结果、清理和资格释放 |
| R5 | P0 | 未验证恢复者接管 `prepared` 记录的 CAS；`requested` 后禁止重发未独立覆盖 | C-53、C-54 | 覆盖 prepared 接管与 requested 禁止重发 |
| R6 | P0 | 内存回调失败不能证明数据库事务原子性 | C-56 | 明确 Mock 事务模型；真实 DB 另行验证 |
| R7 | P1 | C-44/C-45 及静态用例的声明范围过宽 | C-20、C-32、C-39、C-44、C-45 | 断言与 `claim_scope`、`limitations` 对齐 |
| R8 | P1 | 整改后缺少独立重跑与验收门禁 | 全部 | 新批次、完整证据、独立签字 |

R3～R6 是最终验收的阻断项。R1/R2 是证据可信度的阻断项。R7 是声明准确性问题，不修则报告仍可能误导。

## 4. R1：批次身份与报告统一

### 4.1 问题

当前存在两套身份：

```text
原始报告：run_id = p2-20261118-004439-r2
          test_commit = 3861675+working-tree

独立复跑：run_id = p2-independent-20261118-r2
          test_commit = 3c49c7d
```

两者不是同一批次，不能拼接成一份正式报告。原始 `artifacts/p2-contract/p2-20261118-004439-r2/` 在当前机器和 Git 中不存在，无法作为本轮正式验收证据。

### 4.2 整改要求

1. 每次正式执行只生成一个 `run_id`，所有 56 项记录必须使用同一 `run_id`。
2. `run_id` 由 preflight 生成并写入 `preflight.json`，测试代码不得自行覆盖。
3. `test_commit` 由 `git rev-parse HEAD` 生成；工作树不干净时必须标记 `+dirty`，且报告不得宣布正式验收。
4. preflight 记录：
   - Git commit、分支、`git status --porcelain`；
   - 正式测试提交 `test_commit`；如报告单独提交，另记 `report_commit`；
   - 设计文件 `docs/P2_PROVIDER_CONTRACT_DESIGN.md` 的 SHA-256；
   - 测试文件 SHA-256；
   - OS、内核、Node 版本、隔离命令、环境清理命令；
   - 开始/结束时间、执行人 `executor`、复核人 `reviewer`（执行阶段可为空）。
5. 报告只能引用一个正式 batch；原始批次和独立复跑批次放入“历史证据”附录。
6. 新报告不得覆盖 `docs/validation/P2_CONTRACT_VALIDATION_REPORT.md`；建议新增：
   - `docs/validation/P2_CONTRACT_VALIDATION_REPORT_REMEDIATION.md`。
7. 正式报告采用用例级 `verification_level` 统计（预期 static 14 / mock 42）；“static 文件 5 / mock 文件 51”只能作为文件组织说明。
8. 正式批次必须在**干净提交**上执行。G1～G4 的测试整改完成后，需经独立的 test-only 提交授权节点（G4.5）提交并确认工作树 clean；G5 不再修改测试。
9. 证据目录必须在 Git 工作树之外，或位于明确排除的忽略路径；正式运行产生的 `cases.jsonl`/`run.log` 不得让 `git status` 变脏，否则 preflight 的 clean 事实不成立。

### 4.3 验收标准

- 56 项记录 `run_id` 完全一致；
- 报告中的 `run_id` 与 `cases.jsonl` 完全一致；
- 报告中的 `test_commit` 与 preflight 一致；
- 正式批次 preflight 的 `git_status_porcelain` 为空；
- 证据目录在工作树外或已被排除，运行后源码/测试树仍 clean；
- 报告采用用例级统计，且与 `cases.jsonl` 的 14/42 一致；
- 原始批次、独立复跑批次、整改批次分开列示；
- 任何 `+dirty` 工作树不得签正式验收。

## 5. R2：证据记录器整改

### 5.1 当前缺陷

`tests/p2-contract/harness.mjs:487` 的 `recordCase()`：

- 缺少授权申请要求的 `preconditions`、`steps`、`expected`、`actual`、`failure_class`、`evidence_paths`；
- 没有区分 `executor`（执行者）与 `reviewer`（复核者），测试执行者可能被误记为复核人；
- `...meta` 放在固定字段之后，允许覆盖 `id`、`result`、`run_id` 等身份字段；
- 未设置 `P2_RUN_DIR` 时直接 `return`，静默丢失证据；
- `environment`、`design_version` 是硬编码；
- 默认 `test_commit` 可能造成错误归属；
- 写入后只做可读检查时，报告可能误称为持久化保证。

### 5.2 目标记录格式

每条记录至少包含：

```text
case_id             P2-C-XX
run_id              本轮唯一 run-id
design_version      v2.3.3
design_sha256       设计文件 SHA-256
test_commit         执行时 Git commit（含 dirty 标记）
environment         OS、Node、Mock profile、隔离方式
preconditions       初始 Mock/数据库/文件状态
steps               可复现步骤
expected            来自 P2 设计的预期
actual              实际结果
result              PASS | FAIL | BLOCKED（沿用当前授权格式）
verification_status VERIFIED | NOT_VERIFIED | DEFERRED
verification_level  static | mock
claim_scope         design_contract | mock_behavior
limitations         本用例不能声称的内容
mock_state_model    适用的 Mock 状态模型；不适用时填 none
mock_transaction_model 适用的 Mock 事务模型；不适用时填 none
failure_class       契约缺陷 / 测试缺陷 / 环境限制 / 未执行 / none
evidence_paths      日志、fixture、transcript、静态扫描输出
timestamp           UTC ISO-8601
executor            测试执行者
reviewer            复核者；测试执行时为 null
review_status       PENDING | ACCEPTED | REJECTED
```

`verification_status` 与 `result` 的关系：

| 报告状态 | `result` | 含义 |
|---|---|---|
| VERIFIED / PASS | `PASS` | 在声明的 `verification_level` 与 `claim_scope` 内通过 |
| FAIL | `FAIL` | 在声明的层级内失败，保留失败证据 |
| NOT_VERIFIED | `BLOCKED` | 没有足够证据证明目标；不得写成 PASS |
| DEFERRED | `BLOCKED` | 明确推迟到后续独立验证阶段；写明责任阶段 |

`executor`、`reviewer`、`review_status` 和 `verification_status` 属于本整改方案建议的证据格式扩展；G1 授权时必须明确接受该扩展，否则不得用“已满足原证据格式”表述。

### 5.3 记录器规则

1. `case_id`、`run_id`、`result`、`verification_level`、`claim_scope`、`test_commit` 为保留字段，`meta` 不得覆盖。
2. `P2_RUN_DIR` 缺失、不可写、路径不存在时，测试必须 **失败退出**，不得静默跳过。
3. 正式证据写入必须检查写入错误；任何证据写入失败都必须使测试批次失败，不得继续生成看似完整的报告。
4. 如果报告要声称“崩溃后仍保留证据”，必须执行 `fsync` 并验证返回值；如果只做写后可读检查，报告中必须称为“写后完整性检查”，不得称为持久化保证。
5. `evidence_paths` 中的路径必须相对 run 目录，且存在。
6. PASS 的 `failure_class` 为 `none`；FAIL/BLOCKED 必须填写分类、原因和责任阶段。
7. `PASS` 必须同时满足 `verification_status=VERIFIED`；没有足够证据时使用 `NOT_VERIFIED`，推迟到后续阶段时使用 `DEFERRED`，二者均映射为 `result=BLOCKED`，不得静默写成 PASS。
8. 每条记录必须填写 `limitations`；没有限制时写 `none`，不能省略。
9. 使用 Mock 状态机或 Mock 事务的用例必须填写 `mock_state_model` / `mock_transaction_model`，并在报告中单独说明其不包含的真实进程/数据库范围。
10. `executor` 与 `reviewer` 必须是不同身份；测试执行时 `reviewer=null`、`review_status=PENDING`，不得由执行者自填为复核人。
11. 独立复核完成后，由复核步骤生成最终证据清单，填写 `reviewer` 和 `review_status`，不回写测试执行时的原始 `cases.jsonl`，而是生成带复核签名的派生清单。
12. 增加记录器自测：
   - 缺字段拒绝；
   - 保留字段覆盖拒绝；
   - 缺 run 目录失败；
   - 重复 case_id 拒绝；
   - 非法 `verification_level`/`claim_scope`/`verification_status`/`review_status` 拒绝；
   - `PASS` 但 `verification_status!=VERIFIED` 拒绝；
   - `executor==reviewer` 拒绝；
   - 证据写入失败时批次失败。

### 5.4 验收标准

- 56 条记录字段完整率 100%；
- 无任何身份字段被 `meta` 覆盖；
- 缺 `P2_RUN_DIR` 时测试返回非 0；
- 记录器自测全部 PASS；
- 每条记录都有 `verification_status` 和 `limitations`；
- `PASS` 记录全部为 `verification_status=VERIFIED`；
- `executor` 与 `reviewer` 不混用；执行阶段 `review_status=PENDING`；
- 证据写入失败会使批次失败；
- 记录总数、case_id 唯一性、结果与 TAP 日志一致。

## 6. R3：JCS 与 `sha256-jcs-v1` 整改

### 6.1 问题

P1 冻结的 `sha256-jcs-v1` 明确要求 RFC 8785 JCS：

- 对象键按 UTF-16 code unit 排序；
- 字符串按 JCS 转义，输出 UTF-8；
- 不做 Unicode 归一化；
- 拒绝孤立代理项；
- 数字按 ECMAScript Number 序列化；
- 拒绝 NaN、Infinity；
- 超出 IEEE-754 安全整数的值必须由 Schema 约束为字符串或拒绝；
- 不补默认值；字段缺失、显式 `null`、显式默认值不同；
- `tool_schema_version` 必填并参与 hash。

当前 `tests/p2-contract/harness.mjs:18` 的 `canonicalJson()` 只做了：

```js
Object.keys(value).sort()
JSON.stringify(...)
```

这不能证明：

- 数字边界和非法数字处理正确；
- 孤立代理项被拒绝；
- 字符串转义符合 JCS；
- 缺失/null/默认值语义正确；
- 与 P1 冻结实现兼容。

因此 C-06、C-07、C-21、C-37、C-40、C-47 的 PASS 不能作为 P1 `payload_hash` 兼容性证据。

### 6.2 整改要求

**“接入一个名字叫 JCS 的库”不等于通过。** 验收目标是 P1 规定的输入、规范化过程、哈希结果完全一致，而不是依赖实现名称或自我一致。

1. 在 test-only harness 中实现或引入经审定的 JCS 规范化器；算法标识仍为 `sha256-jcs-v1`。
2. 增加**固定输入 + 固定预期 canonical 输出 + 固定预期 SHA-256** 的测试向量，至少覆盖：
   - 对象键按 UTF-16 code unit 排序，数组保持原顺序；
   - UTF-8 输出，控制字符、引号、反斜杠、非 ASCII 字符的 JCS 转义；
   - 数字序列化边界：安全整数、超安全整数、浮点表示、`-0`、NaN、Infinity；
   - 孤立高/低代理项拒绝；
   - 缺失、显式 `null`、显式默认值三者不被合并；
   - `arguments` 为字符串再包 JSON 时拒绝；
   - `tool_name`、`arguments`、`tool_schema_version` 三个字段都参与 hash；
   - `tool_schema_version` 缺失时拒绝；
   - Schema 版本升级后，历史记录按写入时算法/版本解释，不静默重算或复活。
3. 对 `payloadHash()`、`schemaSnapshot()`、`deepSeekEvidence()` 的 hash 生成路径统一使用同一个规范化器，并共享同一组 JCS fixture。
4. 增加差分测试：对同一组 fixture，与审定的独立参考实现比较 canonical 输出和 hash；参考实现不得调用被测实现。
5. 不得把“当前实现的 hash 与当前实现自己一致”当作通过；必须有外部固定向量和独立预期哈希。
6. 如果测试和被测实现共用同一套错误逻辑，则该用例只能算 `NOT_VERIFIED`，不能算 PASS。

### 6.3 受影响用例

| 用例 | 当前用途 | 整改 |
|---|---|---|
| P2-C-06 | 同 payload 幂等 | 使用合规 JCS；增加数字/转义 fixture |
| P2-C-07 | 同身份不同 payload 冲突 | 使用合规 JCS；增加缺失/null 差异 |
| P2-C-21 | Schema Snapshot 解析 | 使用合规 JCS；校验 digest 可复现 |
| P2-C-37 | Schema Snapshot digest | 使用固定向量，不只匹配 `^sha256-jcs-v1:` |
| P2-C-40 | DeepSeek parameter_profile_hash | 使用固定向量；明确非敏感 |
| P2-C-47 | 键顺序不同仍幂等 | 使用合规 JCS；增加数组/嵌套对象 |

### 6.4 验收标准

- 固定 JCS 向量全部 PASS，且预期 canonical 输出与预期 SHA-256 均来自独立固定值；
- 非法输入全部明确拒绝；
- 同一 payload 在不同键顺序下 hash 相同，数组顺序变化时 hash 不同；
- 缺失/null/默认值 hash 不同；
- `tool_name`、`arguments`、`tool_schema_version` 任一变化都会改变 hash；
- Schema 版本升级不静默重算历史记录；
- 与独立参考实现差分结果为 0；
- 报告明确写出“只验证 test-only JCS 实现，不验证生产实现”。

## 7. R4：C-52 Probe 过期与迟到结果

### 7.1 问题

当前 `CircuitBreaker.completeProbe()` 只校验 token 和 probe 存在，没有校验 `now < expiresAt`。如果调用方没有先执行 `expireProbe()`，过期 probe 的迟到成功仍可能被接受。

C-52 当前只测试：

- 第二个 probe 获取失败；
- 错误 token 返回 `applied: false`；
- 显式 `expireProbe()` 后回到 open。

没有测试：

- probe 已过期但尚未清理；
- 旧 probe 此时返回成功；
- 迟到成功不得关闭熔断；
- 清理动作必须取消/失效在途探测；
- 新 generation 不被旧结果污染。

### 7.2 新增/补强测试

**“过期”和“清理”必须彻底分开。** 租约有效性必须由结果提交路径本身判断；清理只是资源管理机制，不能成为正确性前提。

建议新增 `P2-R-03`（或经批准后并入 C-52）严格按以下步骤：

1. 创建 Probe，取得租约。
2. 推进时钟，使租约过期。
3. **不调用 `expireProbe()`**。
4. 让旧 Probe 返回成功。
5. 验证成功结果被拒绝，Circuit Breaker 不进入 closed，不增加成功计数。
6. 再执行清理，验证过期租约释放、状态转换和 generation 规则。
7. 清理后新 Probe 可获取；旧 Probe 再次返回结果不得影响新 generation。

时间线示例：

```text
t=0      open，cooldown 结束
t=1000   acquireProbe(A) 成功，expiresAt=1100
t=1200   A 已过期；expireProbe() 尚未调用
t=1201   completeProbe(A, success)  -> 必须 rejected/expired，不得 closed
t=1202   执行 expireProbe()，租约释放
t=1203   新 probe B 可获取，generation 已变化
t=1300   旧 A 再次 complete  -> 不得影响 B
```

同时覆盖：

- `completeProbe()` 自身检查 `now >= expiresAt`，不依赖调用方先清理；
- 清理失败/未清理时，旧结果仍不得提交；
- 清理与进入 open/冷却的状态转换（Mock 层可验证状态，不宣称 DB 原子性）；
- 迟到失败同样不得污染新 generation；
- 同一逻辑请求只结算一次。

### 7.3 验收标准

- 过期但未清理的 probe 成功结果被拒绝；
- 正确性不依赖调用方先执行清理；
- 清理后旧 token 不可用；
- 旧 generation 结果不改变新状态；
- 唯一 probe 资格仍成立；
- 明确声明：这是 Mock 状态机，不是真实并发/DB 验证。

## 8. R5：C-53/C-54 恢复者接管 `prepared` 与 `requested` 禁止重发

### 8.1 问题

当前 C-53 只做：

```js
const first = turn.acquireSend('worker-a');
assert.equal(first.won, true);
assert.equal(turn.acquireSend('recovery-b').won, false);
```

这证明“同一个内存对象上第二个调用失败”，没有证明：

- 原工作者在 `prepared` 状态退出；
- 持久化记录仍为 `prepared`；
- 恢复工作者可以竞争 CAS；
- 只有一个恢复者胜出；
- 失败者不得发送、不得换新身份；
- 胜出者使用原 `request_id`/`turn_id`；
- 已进入 `requested` 后，恢复者不得重新取得发送资格或自动重放。

### 8.2 新增/补强测试：prepared 接管

建议新增 `P2-R-04`（或经批准后并入 C-53），使用**两个独立工作者 + 持久化记录模型 + 竞争 CAS**，而不是同一个内存对象上的先到先得。

关键状态边界：`prepared → requested` 的 CAS 成功，才表示取得一次性发送资格；因此“已经取得发送资格”的原工作者，持久化记录不应仍为 `prepared`。

测试步骤：

1. 创建 `prepared` 记录并持久化。
2. worker-A 读取记录，但在执行 `prepared → requested` CAS **之前**退出。
3. 确认持久化记录仍然是 `prepared`，worker-A 没有发送资格。
4. 恢复者 R1、R2 分别读取同一条记录。
5. R1、R2 竞争同一条记录的 CAS。
6. 只有一个恢复者成功，将记录推进到 `requested`。
7. 失败者不得发送、不得生成新 `request_id` 或 `turn_id`。
8. 胜出者必须使用原来的 `request_id`、`turn_id`。
9. 记录 CAS 结果、worker 身份、generation、持久化状态。

### 8.3 新增反例：requested 后退出

必须同时覆盖另一条规则：

1. worker-A 成功执行 `prepared → requested` CAS 后退出。
2. 持久化记录为 `requested`。
3. 恢复者 R1、R2 读取记录，尝试取得发送资格。
4. 恢复者不得再次获得发送资格。
5. 不得因为恢复者没有看到发送结果，就把记录退回 `prepared` 或自动重放。
6. 无法证明未发送时，进入 `unknown`；不自动新建 turn、不重发。
7. 任何恢复者都不得生成新 `request_id` / `turn_id`。

### 8.4 报告字段

```text
mock_state_model: <两个独立 worker + 持久化 prepared/requested 记录 + CAS 的参考模型>
不包含：真实进程退出、真实 SIGKILL、真实 SQLite 并发/锁、真实恢复调度
```

### 8.5 验收标准

- `prepared` 接管路径被真实模拟；
- `requested` 后恢复者不得重新取得发送资格；
- 唯一胜出者可发送；
- 失败者零发送、零 Handler、零 Claim；
- 不产生新身份；
- 不把 `requested` 退回 `prepared`，不自动重放；
- 报告写明 `mock_state_model` 及其不包含的真实进程/数据库范围；
- 明确声明：Mock 状态机，不是真实 SIGKILL/DB 并发验证。

## 9. R6：C-56 ToolCall 原子提交

### 9.1 问题

当前 C-56：

```js
turn.persistToolCalls(['a', 'b'], () => { throw new Error('receipt failed'); });
assert.equal(turn.state, 'response_persisted');
```

这只能证明内存对象在回调抛异常后没有改成 `toolcalls_persisted`，不能证明：

- 所有 ToolCall 接收记录与 `toolcalls_persisted` 状态在同一事务中提交；
- 任一写入失败时全部回滚；
- 不会出现部分 ToolCall 已落库、状态未落库的中间态；
- 不会出现状态已落库、ToolCall 缺失的中间态。

### 9.2 整改要求

1. 在 test-only harness 中定义**显式 Mock 事务接口**：

```text
begin()
insertToolCall(...)
markToolCallsPersisted(...)
commit()
rollback()
snapshot()
```

2. 测试至少覆盖：
   - 全部成功：N 个 ToolCall + 状态标记同时可见；
   - 第 k 个 ToolCall 写入失败：全部回滚，状态仍为 `response_persisted`；
   - 状态标记写入失败：全部回滚；
   - 重复提交：不产生第二套记录；
   - 提交后崩溃语义：只验证 Mock 快照，不宣称 DB 恢复。
3. 明确在报告中写：

```text
mock_transaction_model: <显式 begin/insert/mark/commit/rollback/snapshot 的参考事务模型>
不包含：真实 SQLite 事务、WAL、锁竞争、进程崩溃、断电恢复
```

> C-56 的 Mock 事务只证明参考事务模型的 all-or-nothing 行为，不证明生产数据库事务、WAL、崩溃恢复或 SIGKILL 行为。

4. 真实数据库事务必须另立 `subprocess`/持久化验证门禁，不能在本次 Mock 报告中宣称。

### 9.3 验收标准

- 所有成功/失败分支的快照符合 all-or-nothing；
- 不存在部分 ToolCall 或部分状态；
- 报告写明 `mock_transaction_model` 及其不包含的真实数据库范围；
- 报告明确区分 Mock 事务与真实 DB 事务；
- 真实 DB 事务仍为 `NOT_VERIFIED` / `DEFERRED`，不得写成 PASS。

## 10. R7：C-44/C-45 与静态用例范围收窄

### 10.1 C-44：逻辑请求只结算一次

当前只记录一次失败。应补强：

- 同一逻辑请求重试 3 次，最终失败只结算 1 次；
- 重试过程中成功不结算失败；
- 并发/迟到结果不重复结算；
- generation 不匹配的结果不生效；
- 认证/参数/协议错误不计入熔断失败窗口（按设计）。

### 10.2 C-45：隔离键

当前只是两个独立对象互不影响。应补强：

- 使用 `provider + endpoint + protocol` 键的注册表；
- 同一键共享状态；
- 不同键完全隔离；
- 一个 endpoint 熔断不影响另一个；
- 键变更/恢复不误用旧状态。

### 10.3 静态用例声明收窄

| 用例 | 当前实际验证 | 报告应写 |
|---|---|---|
| C-20 | 测试源码关键词扫描 | “测试源码未发现网络 API 引用”，不是“运行时绝对无网络” |
| C-32 | 设计文档出现 Locality 角色名 | “设计文本包含责任主体”，不是“Locality 职责已验证” |
| C-39 | 设计文档包含 Run/Wait/Checkpoint 关键词 | “设计文本包含持久化位置”，不是“恢复机制已完整验证” |
| C-42/C-43 | Mock Endpoint 分类 | “Mock 连接目标分类通过”，不是“真实代理/DNS/Socket Peer 安全” |
| C-46/C-54/C-55 | 内存状态机恢复 | “Mock 状态转换通过”，不是“真实 SIGKILL/重启恢复” |

### 10.3.1 结果状态

报告必须区分四种状态，不能把降级项悄悄算成 PASS：

| 状态 | 含义 | 报告处理 |
|---|---|---|
| PASS | 在声明的 `verification_level` 与 `claim_scope` 内通过 | `result=PASS`、`verification_status=VERIFIED` |
| FAIL | 在声明的层级内失败 | `result=FAIL`；保留失败证据 |
| NOT_VERIFIED | 没有足够证据证明目标 | `result=BLOCKED`；写明缺口 |
| DEFERRED | 明确推迟到后续独立验证阶段 | `result=BLOCKED`；写明责任阶段 |

以下用例不得因为静态扫描或 Mock 模型通过而保留更高层级的安全声明：

- C-20：不得声称运行时绝对无网络；
- C-32：不得声称 Locality 职责已验证；
- C-39：不得声称恢复机制已完整验证；
- C-42/C-43：不得声称真实代理/DNS/Socket Peer 安全；
- C-44/C-45：不得在未补强前声称逻辑请求只计一次/生产隔离键正确。

### 10.4 验收标准

- 每个用例都有 `limitations` 字段；
- 报告按 `verification_level` 分列，不再用“PASS 总数”掩盖层级；
- 每个用例都有 `verification_status`，PASS 必须对应 VERIFIED；
- 不具备证据的项使用 NOT_VERIFIED 或 DEFERRED，不强行补成 PASS；
- 所有“不得声称”的内容与授权申请 §5.1 一致；
- 静态用例单独汇总，不并入 mock 行为统计。

## 11. 原 56 项用例映射

下表的“目标层级”只表示测试层级；最终状态仍按 §10.3.1 的 PASS / FAIL / NOT_VERIFIED / DEFERRED 判定，不能因为“目标层级”是 mock 就自动算 PASS。

### 11.1 保留并补强（行为类）

| 用例 | 当前层级 | 整改动作 | 目标层级 |
|---|---|---|---|
| C-02 | mock/design_contract | 保留；补 `preconditions`/`steps` | mock/design_contract |
| C-03 | mock/design_contract | 保留；补未知值变体 | mock/design_contract |
| C-04 | mock/design_contract | 保留；补数组/`null`/嵌套 | mock/design_contract |
| C-05 | mock/design_contract | 保留；补大小写/长度边界 | mock/design_contract |
| C-06 | mock/mock_behavior | **改用合规 JCS**；补数字/转义 fixture | mock/mock_behavior |
| C-07 | mock/mock_behavior | **改用合规 JCS**；补缺失/null 差异 | mock/mock_behavior |
| C-08 | mock/design_contract | 保留；补 index 边界 | mock/design_contract |
| C-12 | mock/mock_behavior | 保留；补 5xx/预算/身份复用 | mock/mock_behavior |
| C-13 | mock/mock_behavior | 保留；补 loopback 变体 | mock/mock_behavior |
| C-14 | mock/design_contract | 保留 | mock/design_contract |
| C-16 | mock/design_contract | 保留 | mock/design_contract |
| C-17 | mock/design_contract | 保留 | mock/design_contract |
| C-19 | mock/design_contract | 保留；补注入文本变体 | mock/design_contract |
| C-21 | mock/design_contract | **改用合规 JCS**；补可复现性 | mock/design_contract |
| C-26 | mock/design_contract | 保留；明确“非真实 DeepSeek” | mock/design_contract |
| C-27 | mock/mock_behavior | 保留；补非流式完整性 | mock/mock_behavior |
| C-28 | mock/design_contract | 保留；补矩阵全分支 | mock/design_contract |
| C-30 | mock/design_contract | 保留；补 message/retryable | mock/design_contract |
| C-33 | mock/design_contract | 保留；补“无读回 API”静态检查（如可） | mock/design_contract |
| C-34 | mock/design_contract | 保留；补 deadline 边界 | mock/design_contract |
| C-35 | mock/design_contract | 保留；补字段类型边界 | mock/design_contract |
| C-36 | mock/design_contract | 保留；补 RFC 4648 向量 | mock/design_contract |
| C-37 | mock/design_contract | **改用合规 JCS + 固定向量** | mock/design_contract |
| C-38 | mock/mock_behavior | 保留；补状态转换全图 | mock/mock_behavior |
| C-40 | mock/design_contract | **改用合规 JCS + 固定向量** | mock/design_contract |
| C-41 | mock/design_contract | 保留；补代理项边界 | mock/design_contract |
| C-47 | mock/mock_behavior | **改用合规 JCS**；补嵌套/数组 | mock/mock_behavior |
| C-48 | mock/design_contract | 保留；补日期/时钟边界 | mock/design_contract |
| C-49 | mock/design_contract | 保留；补白名单/冲突键 | mock/design_contract |
| C-50 | mock/design_contract | 保留 | mock/design_contract |
| C-51 | mock/mock_behavior | 保留；补窗口边界 | mock/mock_behavior |

### 11.2 需要补强或重写（状态机/事务类）

| 用例 | 当前问题 | 整改动作 | 目标层级 |
|---|---|---|---|
| C-44 | 只记录一次失败 | 补逻辑请求重试、并发、generation | mock/mock_behavior |
| C-45 | 两个独立对象 | 改为键控注册表，验证隔离键 | mock/mock_behavior |
| C-52 | 未覆盖过期 Probe 迟到成功 | 补过期时间线、清理、generation | mock/mock_behavior |
| C-53/C-54 | 只测先到先得；未覆盖 requested 后恢复者 | 补 prepared 接管 + requested 禁止重发 | mock/mock_behavior |
| C-56 | 内存回调不等于事务 | 显式 Mock 事务接口 + all-or-nothing | mock/mock_behavior |

### 11.3 保留但收窄声明（Mock/静态）

| 用例 | 当前层级 | 整改动作 |
|---|---|---|
| C-09 | static/design_contract | 保留；单独列入静态汇总 |
| C-11 | static/design_contract | 保留；单独列入静态汇总 |
| C-15 | static/design_contract | 保留；单独列入静态汇总 |
| C-18 | static/design_contract | 保留；单独列入静态汇总 |
| C-23 | static/design_contract | 保留；单独列入静态汇总 |
| C-24 | static/design_contract | 保留；单独列入静态汇总 |
| C-25 | static/design_contract | 保留；单独列入静态汇总 |
| C-29 | static/design_contract | 保留；单独列入静态汇总 |
| C-31 | static/design_contract | 保留；单独列入静态汇总 |
| C-42 | mock/mock_behavior | 保留；`limitations` 写明真实代理/DNS 未验证 |
| C-43 | mock/mock_behavior | 保留；`limitations` 写明真实 Socket Peer 未验证 |
| C-46 | mock/mock_behavior | 保留；`limitations` 写明真实 SIGKILL 未验证 |
| C-54 | mock/mock_behavior | 保留；`limitations` 写明真实进程恢复未验证 |
| C-55 | mock/mock_behavior | 保留；`limitations` 写明真实持久化恢复未验证 |

### 11.4 静态/设计文本类

| 用例 | 当前实际验证 | 整改动作 |
|---|---|---|
| C-01 | 设计文本包含 Provider 方法/禁止项 | 保留为 static；不得声称真实接口已检查 |
| C-20 | 测试源码关键词扫描 | 保留为 static；补“仅测试源码”声明 |
| C-22 | 设计文本 + `duplicateReport` 无 hash | 保留；明确不是生产 Adapter 验证 |
| C-32 | 设计文本包含 Locality 角色 | 保留为 static；补“职责文本存在”声明 |
| C-39 | 设计文本包含持久化位置 | 保留为 static；补“恢复行为未验证”声明 |

### 11.5 需要修正的用例

| 用例 | 问题 | 处理 |
|---|---|---|
| C-10 | 自证式 `JSON.parse`，不调用 harness | 重写为真实 fixture/harness 测试；若 v1 不支持流式 ToolCall，则标记 `NOT_VERIFIED`（`result=BLOCKED`），不得 PASS |
| C-44 | 断言过弱 | 按 §10.1 补强 |
| C-45 | 断言过弱 | 按 §10.2 补强 |
| C-52 | 缺关键反例 | 按 §7 补强 |
| C-53 | 缺恢复者接管 | 按 §8 补强 |
| C-56 | 缺事务原子性 | 按 §9 补强 |

## 12. 建议新增的整改专用用例

以下编号是**建议**，需批准后分配；不得直接修改冻结设计的 P2-C-01～56 清单。

| 建议编号 | 目的 | 层级 | 证据 |
|---|---|---|---|
| P2-R-01 | 证据记录器：完整字段、保留字段不可覆盖、缺目录失败 | static/mock | 记录器自测日志 |
| P2-R-02 | JCS 固定向量与拒绝向量 | mock | fixture + 固定 canonical 输出 + 固定 SHA-256 |
| P2-R-03 | 过期 Probe 迟到成功/清理/generation | mock | 状态时间线 transcript |
| P2-R-04 | prepared 接管 CAS 唯一胜者 + requested 禁止恢复者重发 | mock | CAS transcript + 持久化快照 |
| P2-R-05 | Mock 事务 all-or-nothing | mock | 事务快照/回滚日志 |
| P2-R-06 | 逻辑请求熔断只结算一次 | mock | 计数时间线 |
| P2-R-07 | 熔断隔离键 | mock | 键控注册表快照 |
| P2-R-08 | 范围声明审计：每个 PASS 有 `limitations` | static | 报告/记录字段检查 |

P2-R-03～P2-R-07 只证明 Mock 参考模型，不证明真实并发、DB、SIGKILL 或网络。

### 12.1 计数规则

正式报告必须分开列示：

| 分类 | 数量 | 用途 |
|---|---:|---|
| 原始 P2-C 用例 | 56 | 原冻结验证矩阵 |
| P2-R 整改专用测试 | 最多 8 | 验证本轮整改本身 |
| 合计 | 最多 64 | **不是**原始 P2-C 的通过率 |

不得把 `P2-R-02` 的 JCS 固定向量 PASS 直接当作 C-06、C-07、C-21、C-37、C-40、C-47 全部通过。P2-R 只能作为整改基础设施/补强证据，原用例仍必须各自执行并各自记录。

### 12.2 覆盖关系

| P2-R | 覆盖的整改能力 | 仍需独立执行的 P2-C |
|---|---|---|
| P2-R-01 | 证据记录器字段/身份/失败处理 | 全部 56 项（记录器是基础设施，不替代用例） |
| P2-R-02 | JCS 规范化器与固定向量 | C-06、C-07、C-21、C-37、C-40、C-47 各自仍须用合规 JCS 执行 |
| P2-R-03 | Probe 过期/清理/generation | C-52 仍须记录自己的时间线和结果 |
| P2-R-04 | prepared 接管 + requested 禁止重发 | C-53/C-54 仍须分别记录 |
| P2-R-05 | Mock 事务 all-or-nothing | C-56 仍须记录；真实 DB 仍为 NOT_VERIFIED/DEFERRED |
| P2-R-06 | 逻辑请求只结算一次 | C-44 仍须记录 |
| P2-R-07 | 熔断隔离键 | C-45 仍须记录 |
| P2-R-08 | 范围/状态/限制字段审计 | 全部 56 项仍须逐项填写 |

## 13. 整改执行顺序与门禁

每个 Gate 都是独立授权节点，不得把一次总授权解释为可以连续完成全部工作。每个 Gate 的“确认人”均为项目负责人书面确认后，方可进入下一节点。

| 阶段 | 性质 | 允许执行 | 禁止执行 | 退出条件 |
|---|---|---|---|---|
| G0 | 整改方案评审 | 评审、修改文字、批准方案 | 修改测试、重跑、提交、打 tag | 本方案经项目负责人书面批准 |
| G1 | R1/R2 授权 | 修改 `tests/p2-contract/harness.mjs` 的记录器；增加记录器自测；增加 preflight/环境捕获 | 修改 JCS、状态机、C-52/C-53/C-56 行为；重跑正式批次；改 `src/` | 记录器自测 PASS；缺字段/覆盖/缺目录均失败；preflight 产物完整 |
| G2 | R3 授权 | 修改 JCS 规范化器与 fixture；增加固定向量/差分测试 | 修改 Probe/CAS/事务；重跑正式批次；改 `src/` | 固定向量全部 PASS；非法输入全部拒绝；差分结果为 0 |
| G3 | R4/R5/R6 授权 | 修改 CircuitBreaker、TurnState、Mock Transaction；增加 P2-R-03～05 | 把 Mock 结果宣称为真实 DB/进程；改 JCS 以外算法；改 `src/` | 过期 Probe、恢复者 CAS、all-or-nothing 反例全部 PASS |
| G4 | R7 授权 | 补强 C-44/C-45；增加 `limitations`、`verification_status`；修正静态声明 | 为追求全绿而扩大验证范围；把 NOT_VERIFIED 写成 PASS | 每个 PASS 有 VERIFIED；降级项有理由；static/mock 分列 |
| G4.5 | 测试整改提交准备 | 申请单独的 test-only 变更集提交授权；提交 G1～G4 已完成并验收的测试/验证文档（不含最终报告）；记录 commit hash | 运行正式批次；修改测试；提交 `src/`；提交 artifacts/证据；修改 P1/P2 冻结设计；打 tag（除非另行授权） | 冻结文件未改；测试代码定稿；工作树 clean；提交只含 test-only 变更 |
| G5 | R8 授权 | 在 G4.5 的干净提交上执行唯一正式整改批次；生成新 `run_id`、日志、cases、报告；证据目录在工作树外或已排除 | 修改测试；提交/tag；混用旧批次；在 `+dirty` 工作树上运行正式批次 | 56 项 + P2-R 项均有明确状态；preflight clean；报告/证据/commit 一致；无未解释 FAIL |
| G6 | 正式验收 | 复核报告与证据；填写 `reviewer`/`review_status`；决定 P2 Mock/静态是否冻结；移交下一阶段 | 启动 P3～P6；真实 Provider/网络/子进程验证；修改冻结设计 | 项目负责人/独立复核人签字；六条验收标准全部满足 |

**G1～G4.5、G5 未获授权前，不修改 `tests/p2-contract/`、不重跑、不提交、不打 tag。G4.5 是独立的 test-only 提交授权节点，不默认包含在 G1～G4 中；G5 也不默认包含提交权限。**

补充说明：G5 的正式测试必须在 G4.5 的 clean commit 上运行；证据和报告草稿先写入工作树外或已排除目录。若最终报告需要进入 `docs/validation/`，该提交应是**独立的 docs-only 提交**，不修改测试、不改变 `test_commit`；或者在 G6 作为附件归档。这样不会再次产生“测试代码未提交 → `+dirty` → 无法验收”的矛盾。

## 14. 整改后的验收标准

### 14.1 最终验收六条

1. **P1、P2 冻结设计文件没有被修改。**
2. **旧批次与整改批次完全隔离，正式报告只认一个新批次。**
3. **56 项逐项有明确状态、验证层级、声明范围和限制说明。**
4. **R2～R6 的关键问题全部通过对应层级的验证。**
5. **R7 中不具备证据的项目如实降级，不强求 56/56 PASS。**
6. **报告、测试记录、Git commit、证据目录中的身份信息一致。**

### 14.2 六条的展开检查

1. `git diff` 对 P1/P2 冻结文档为空；设计文件 SHA-256 与冻结提交一致。
2. 正式报告只引用一个整改 `run_id`；原始批次、独立复跑批次在附录中分开列示。
3. 每项都有 `result`、`verification_status`、`verification_level`、`claim_scope`、`limitations`、`review_status`；无缺项。
4. R2 记录器、R3 JCS、R4 Probe、R5 CAS、R6 Mock 事务均有对应证据和反例。
5. 不具备证据的项标为 `NOT_VERIFIED` 或 `DEFERRED`；这些项不被计入 PASS。
6. `run_id`、`test_commit`、`report_commit`（如有）、`design_sha256`、报告引用、`cases.jsonl`、`run.log`、`SHA256SUMS` 全部一致。
7. G4.5 提交后工作树 clean；G5 在干净提交上运行，运行前 `git_status_porcelain` 为空；证据目录不在工作树内或已被排除。
8. 报告分开列示 56 项 P2-C 与最多 8 项 P2-R；合计最多 64，不作为原始 P2-C 通过率；P2-R 不替代对应 C 用例。
9. 若最终报告提交到 `docs/validation/`，该提交是 docs-only 提交，不修改测试、不改变正式批次的 `test_commit`；不得把报告提交混入测试整改提交。

### 14.3 允许保留的未验证项

- 真实代理、DNS、Socket Peer；
- 真实 SIGKILL/子进程崩溃恢复；
- 真实数据库事务/WAL；
- 真实 Ollama/DeepSeek；
- 生产 Provider/Adapter/ModelRouter 实现；
- P3～P6。

这些必须写入报告“未验证/责任阶段”，不能作为 FAIL 掩盖，也不能作为 PASS 外推。

## 15. 风险与控制

| 风险 | 控制 |
|---|---|
| 看到结果后改测试，造成“移动球门” | 先冻结整改测试设计；改动需独立变更提案 |
| 自研 JCS 仍不合规 | 固定 RFC 8785 向量 + 参考实现差分；不得只自洽 |
| Mock 事务被误读为真实 DB | 报告中强制写“Mock transaction only”；真实 DB 另立门禁 |
| 批次再次混用 | preflight 生成 `run_id`；记录器拒绝跨批次 |
| 范围蔓延到生产实现 | 只改 `tests/p2-contract/` 和验证文档；`src/` 零改动 |
| 用高 PASS 数掩盖低证明力 | 报告按 level/scope 分列，并列出 `limitations`；降级项用 NOT_VERIFIED/DEFERRED |
| 把一次总授权解释成连续执行全部 Gate | 每个 Gate 单独书面确认；G1～G4.5、G5 不默认连带 |
| 干净工作树与提交授权冲突 | G4.5 单独提交 test-only 变更；G5 只在干净提交上运行；证据目录移出工作树/排除 |
| 整改无限扩张 | 本轮只做一次整改、一次复验、一次验收；不新增 P2 设计问题 |

## 16. 本方案不做什么

- 不修改 P1/P2 冻结设计；
- 不实现生产 Provider/Adapter/ModelRouter；
- 不接真实 Ollama/DeepSeek；
- 不使用真实凭据或网络；
- 不做真实 SIGKILL/DB 事务验证；
- 不新增 P2 设计问题，不重新设计 Provider；
- 不启动 P3～P6；
- 不把 Mock/静态 PASS 升级为真实 Provider 验收；
- 不把本轮整改扩展成新的验证阶段；完成一次整改、一次复验、一次正式验收后结束 P2 Mock/静态验证阶段。

## 17. 一句话

**先把测试模型、证据记录和声明范围修到能支撑验收，再谈 56/56；否则 PASS 数量越高，越容易掩盖契约没有被真正验证。**
