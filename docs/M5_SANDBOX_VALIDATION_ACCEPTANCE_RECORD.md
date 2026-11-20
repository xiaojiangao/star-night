# M5 Candidate Sandbox Validation（S1 / L0）验收记录

> 日期：2026-11-20
> 状态：**PASS / CLOSED（S1 / L0）**
> 授权依据：`docs/M5_CANDIDATE_SANDBOX_VALIDATION_AUTHORIZATION_APPLICATION.md`
> 设计依据：`docs/M5_CANDIDATE_SANDBOX_VALIDATION_DESIGN.md`
> 授权基线：HEAD `26ec28d64edafda3481bf2ab84fff9c833de07bc`
> 真实候选行为验证：**BLOCKED**（本阶段未取得真实候选记录）
> 提交状态：**未提交、未推送、未打 tag**

## 1. 阶段结论

S1 / L0 候选沙箱验证能力通过验收：

- 能在隔离临时副本中应用已有 `validated` 候选 Diff；
- 能在副本内重新执行静态检查、定向行为测试与约定回归；
- 能核对原项目未变化并清理副本/进程树；
- 能区分正常退出、超时清理、清理失败、进程启动失败；
- 无法执行回归时不再误判为 `PASS`，而是 `INCOMPLETE`。

本结论只证明“候选代码行为验证机制”可用，不证明真实候选代码正确，也不构成生产安全证明。

## 2. 交付物

```text
新增 src/core/project-copy.js
新增 src/core/sandbox-validation-service.js
新增 tests/sandbox/sbox-tool-gateway.test.mjs
新增 tests/sandbox/sandbox-validation.test.mjs
修改 src/core/candidate-diff-service.js   （仅提取式重构，候选生成协议不变）
```

未修改：

```text
src/core/tool-gateway.js
src/server.js
src/core/edit-service.js
数据库迁移 / UI / API
真实 Provider 配置
```

## 3. 验收证据

本轮最终执行：

```text
tests/sandbox/sandbox-validation.test.mjs   13/13 PASS
tests/sandbox/sbox-tool-gateway.test.mjs    6 pass / 2 expected fail
tests/candidate-diff.test.mjs               13/13 PASS
tests/search-replace-diff.test.mjs          5/5 PASS
npm test                                    668/668 PASS
npm run test:docs                           21/21 PASS
npm run arch:lint                           PASS
```

夹具工具链运行：

```text
service status: FAIL（仅因 SBOX-TOOL-04/05 在无行为修改的夹具上按预期失败）
Diff 应用: PASS
静态检查（副本应用后）: pass
回归测试: 7/7 套件，69/69 用例
进程清理: not_needed / 8 个测试进程均正常结束
原项目完整性: unchanged = true
副本清理: PASS
工具链机制: PASS
```

F4 受控超时清理：

```text
timedOut: true
processTreeCleanup.status: pass
descendantPid: 34680, dead: true
testChildPid: 15004, dead: true
originalIntegrity.unchanged: true
copyCleanup: pass
```

证据目录（仓库外）：

```text
C:\p2-evidence\m5_candidate_sandbox\20261120T151558Z-rework\
  EXECUTION_REPORT.md
  F4_TIMEOUT_EVIDENCE.json
  REWORK_SANDBOX_TESTS.log
  SBOX_BASELINE_TESTS.log
  CANDIDATE_DIFF_TESTS.log
  FULL_TESTS.log
  DOCS_TESTS.log
  ARCH_LINT.log
  RUN_NOTES.md
  SUMMARY.json
  SHA256SUMS.txt
  sandbox-fixture\
```

`SHA256SUMS.txt` 在记录生成时通过本机 `sha256sum -c`；该动作属于执行侧证据，未由验收人独立重跑。

## 4. 本轮修正的断点

```text
F1 正常结束时 processTreeCleanup 描述错误
F2 回归测试只检查退出码，零用例可能假通过
F3 沙箱直接信任候选历史静态检查状态
F4 Windows taskkill /T /F 超时路径未验证
追加修正: 回归未配置/未执行时可能被聚合为 PASS
追加修正: 纯 TS/TSX 静态检查聚合不得声称 pass
```

对应专项测试均在 `tests/sandbox/sandbox-validation.test.mjs` 中，当前 13/13 通过。

## 5. 明确不包含与限制

- **真实候选行为验证：BLOCKED。** 本机没有冻结文档引用的真实候选记录、Diff 正文与对应数据库迁移；没有用 fixture 结果替代真实候选结论。
- 没有 UI/API 入口，没有 Apply 到真实项目，没有真实项目写入。
- 没有 L1/L2 隔离，没有 Windows Job Object / AppContainer。
- L0 不是安全沙箱：不限制网络、不限制副本外文件访问、测试可启动任意子进程。
- 候选记录未保存原始字节哈希；只能证明 LF 归一化内容一致，不能独立证明原始字节一致。
- 副本 `realpath` 检查与文件操作之间仍有 TOCTOU；不防范本机其他进程篡改临时目录。
- 原项目完整性快照排除 `.git`、`.startnight`、`node_modules`、构建/缓存目录等，且上限 3000 文件；`unchanged` 仅指快照覆盖范围。
- 静态检查仅覆盖 JS 语法与 JSON 解析；TS/TSX 为 `not_applicable`，纯 TS/TSX 或部分文件不可检查时整体判 `INCOMPLETE`。
- 沙箱回归为 7 套件 69 用例，不是副本内全量 668 项。
- 仅含 SKIP 用例的套件仍可能满足当前 `PASS` 公式；该语义已披露，留作后续增强。

## 6. 后续状态

```text
S1 / L0:           PASS / CLOSED
真实候选验证:      BLOCKED（需先恢复候选记录）
Apply / 写真实项目: 未授权
Commit / Push / Tag: 未授权
```

提交、推送和 tag 需要单独明确指令；本记录不构成提交授权。
