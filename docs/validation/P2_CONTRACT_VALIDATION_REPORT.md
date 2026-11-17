# P2 Mock 与静态契约验证报告

> 日期：2026-11-18
> run_id：`p2-20261118-004439-r2`
> P1 基线：`provider-gate-p1-frozen` → `ceeed35`
> P2 基线：`provider-gate-p2-frozen` → `3861675`；设计版本 v2.3.3 / `e4f1559`
> 状态：**Mock/静态契约验证完成；不代表真实 Provider、真实网络或真实崩溃恢复已验证。**

## 1. 执行环境与隔离

| 项 | 值 |
|---|---|
| Host | Windows 11 Pro 10.0.26200，Git Bash (MINGW64) |
| Windows Node | v24.14.0 |
| 执行运行时 | WSL Ubuntu，Node v26.7.0 |
| 网络隔离 | `unshare -n`（loopback-only network namespace） |
| 环境清理 | `env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/tmp TMPDIR=/tmp` |
| 敏感环境变量 | 清理后 `(none)` |
| 命令通配符 | 字面 `*`，无反斜杠转义 |
| P1/P2 冻结文件 | 未修改 |
| 真实 Provider / 凭据 / 网络 | 未使用 |

实际执行命令：

```text
wsl.exe -d Ubuntu -- bash -lc 'cd "/mnt/d/AI workspace/startnight" && env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/tmp TMPDIR=/tmp P2_RUN_ID=p2-20261118-004439-r2 P2_TEST_COMMIT=3861675+working-tree P2_RUN_DIR="/mnt/d/AI workspace/startnight/artifacts/p2-contract/p2-20261118-004439-r2" unshare -n node --no-warnings --test --test-concurrency=1 tests/p2-contract/*.test.mjs >> "/mnt/d/AI workspace/startnight/artifacts/p2-contract/p2-20261118-004439-r2/run.log" 2>&1'
wsl.exe -d Ubuntu -- bash -lc 'cd "/mnt/d/AI workspace/startnight" && env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/tmp TMPDIR=/tmp P2_RUN_ID=p2-20261118-004439-r2 P2_TEST_COMMIT=3861675+working-tree P2_RUN_DIR="/mnt/d/AI workspace/startnight/artifacts/p2-contract/p2-20261118-004439-r2" unshare -n node --no-warnings --test --test-concurrency=1 tests/p2-contract/static/*.test.mjs >> "/mnt/d/AI workspace/startnight/artifacts/p2-contract/p2-20261118-004439-r2/run.log" 2>&1'
```

## 2. 结果汇总

| 指标 | 结果 |
|---|---:|
| 用例总数 | 56 |
| PASS | 56 |
| FAIL | 0 |
| BLOCKED | 0 |
| static 用例 | 5 |
| mock 用例 | 51 |
| 重复用例 ID | 0 |
| 遗漏用例 ID | 0 |
| 安全关键用例 PASS（mock/static） | 是 |
| 安全关键用例真实环境验证 | **未执行** |

全量 `npm test` 未在本次执行中重跑；本报告只覆盖 P2 contract tests，不代表全量回归。

## 3. 逐项结果

| Case | 名称 | verification_level | claim_scope | 结果 | 限制 |
|---|---|---|---|---|---|
| P2-C-01 | Provider surface exposes only model communication methods | static | design_contract | PASS |  |
| P2-C-02 | ProviderRequest requires identity and locality | mock | design_contract | PASS |  |
| P2-C-03 | unknown finish_reason fails explicitly | mock | design_contract | PASS |  |
| P2-C-04 | arguments must be JSON object | mock | design_contract | PASS |  |
| P2-C-05 | tool wire name collision fails | mock | design_contract | PASS |  |
| P2-C-06 | duplicate native id same payload is idempotent | mock | mock_behavior | PASS |  |
| P2-C-07 | duplicate native id different payload conflicts | mock | mock_behavior | PASS |  |
| P2-C-08 | missing native id uses local turn index | mock | design_contract | PASS |  |
| P2-C-09 | v1 does not require streaming tool calls | static | design_contract | PASS |  |
| P2-C-10 | streaming tool call completeness requires parseable full args | mock | design_contract | PASS |  |
| P2-C-11 | cancel and deadline are distinct | static | design_contract | PASS |  |
| P2-C-12 | 429 retry is bounded and does not redispatch ToolCall | mock | mock_behavior | PASS |  |
| P2-C-13 | local-only rejects non-loopback endpoint | mock | mock_behavior | PASS |  |
| P2-C-14 | unknown locality policy fails closed | mock | design_contract | PASS |  |
| P2-C-15 | recovery reuses persisted route decision | static | design_contract | PASS |  |
| P2-C-16 | static capability does not imply model support | mock | design_contract | PASS |  |
| P2-C-17 | capability conflict or probe failure is unavailable | mock | design_contract | PASS |  |
| P2-C-18 | provider success text is not execution success | static | design_contract | PASS |  |
| P2-C-19 | ToolResult remains data, not instruction | mock | design_contract | PASS |  |
| P2-C-20 | test code has no real network calls or credentials | static | design_contract | PASS |  |
| P2-C-21 | Schema Snapshot resolves tool and schema version | mock | design_contract | PASS |  |
| P2-C-22 | Adapter reports duplicates, Kernel owns idempotency | static | design_contract | PASS |  |
| P2-C-23 | cancellation signal is not persisted | static | design_contract | PASS |  |
| P2-C-24 | capability persistence distinguishes profile and run snapshot | static | design_contract | PASS |  |
| P2-C-25 | all provider methods share execution policy | static | design_contract | PASS |  |
| P2-C-26 | DeepSeek evidence fields are complete | mock | design_contract | PASS |  |
| P2-C-27 | non-streaming tool turn completes without tool_call_end | mock | mock_behavior | PASS |  |
| P2-C-28 | finish_reason matrix and OpenAI choice validation | mock | design_contract | PASS |  |
| P2-C-29 | retry preserves request and turn identity | static | design_contract | PASS |  |
| P2-C-30 | ProviderError separates normalized and raw codes | mock | design_contract | PASS |  |
| P2-C-31 | StreamEvent has a single terminal event | static | design_contract | PASS |  |
| P2-C-32 | Locality responsibilities are explicit | static | design_contract | PASS |  |
| P2-C-33 | Adapter reports duplicate ids without hash authority | mock | design_contract | PASS |  |
| P2-C-34 | deadline is absolute epoch ms | mock | design_contract | PASS |  |
| P2-C-35 | parameters and usage have validated v1 shapes | mock | design_contract | PASS |  |
| P2-C-36 | Base64URL is deterministic and preserves whitespace ids | mock | design_contract | PASS |  |
| P2-C-37 | Schema Snapshot digest uses sha256-jcs-v1 | mock | design_contract | PASS |  |
| P2-C-38 | Circuit Breaker states and success semantics | mock | mock_behavior | PASS |  |
| P2-C-39 | persistence locations are Run/Wait/Checkpoint | static | design_contract | PASS |  |
| P2-C-40 | DeepSeek parameter_profile_hash is canonical SHA-256 | mock | design_contract | PASS |  |
| P2-C-41 | whitespace native id is encoded, invalid unicode fails | mock | design_contract | PASS |  |
| P2-C-42 | proxy is rejected and proxy credentials are redacted | mock | mock_behavior | PASS | real proxy egress not verified |
| P2-C-43 | DNS, pinned peer and redirect changes are rejected | mock | mock_behavior | PASS | real Socket Peer not verified |
| P2-C-44 | Circuit Breaker counts logical requests once | mock | mock_behavior | PASS |  |
| P2-C-45 | Circuit Breaker isolation is per endpoint key | mock | mock_behavior | PASS |  |
| P2-C-46 | requested state recovers as unknown | mock | mock_behavior | PASS | real SIGKILL not verified |
| P2-C-47 | duplicate id with reordered JSON args is idempotent | mock | mock_behavior | PASS |  |
| P2-C-48 | Retry-After parsing respects clock and deadline | mock | design_contract | PASS |  |
| P2-C-49 | provider_options is deny-all and cannot override Kernel fields | mock | design_contract | PASS |  |
| P2-C-50 | raw provider code is diagnostic only | mock | design_contract | PASS |  |
| P2-C-51 | closed success does not clear failure window | mock | mock_behavior | PASS |  |
| P2-C-52 | half-open probe lease is unique and expires safely | mock | mock_behavior | PASS |  |
| P2-C-53 | prepared record can be taken over by one CAS winner | mock | mock_behavior | PASS |  |
| P2-C-54 | requested record cannot re-acquire send right | mock | mock_behavior | PASS | real SIGKILL not verified |
| P2-C-55 | response_received without persisted copy recovers unknown | mock | mock_behavior | PASS |  |
| P2-C-56 | response_persisted multi-ToolCall receipt is all-or-nothing | mock | mock_behavior | PASS | real subprocess crash not verified |

## 4. 证据

| 证据 | 路径 |
|---|---|
| Preflight | `artifacts/p2-contract/p2-20261118-004439-r2/preflight.md` |
| 逐项结果 | `artifacts/p2-contract/p2-20261118-004439-r2/cases.jsonl` |
| 运行 transcript | `artifacts/p2-contract/p2-20261118-004439-r2/run.log` |
| 测试 harness | `tests/p2-contract/harness.mjs` |
| Mock/契约测试 | `tests/p2-contract/contract.test.mjs` |
| 静态扫描 | `tests/p2-contract/static/scan.test.mjs` |

证据为测试专用 Mock/静态证据，不含真实凭据、Approval Token 或真实用户数据。

## 5. 结论与限制

- P2-C-01～P2-C-56 在 `static`/`mock` 层级全部 PASS，无 FAIL、无 BLOCKED。
- 该结果证明冻结契约可以由测试 harness 一致执行，并形成可复核证据。
- 该结果**不**证明生产 Provider/Adapter/ModelRouter 已实现，也**不**证明真实 Provider 可用。
- C-42/43 的真实代理、DNS、Socket Peer 出口尚未验证。
- C-46/53～56 的真实 SIGKILL/子进程崩溃恢复尚未验证。
- C-09/10/31 等流式契约只在 static/mock 层验证；v1 不要求真实流式 ToolCall。
- P2 设计冻结文件未修改；P1 基线未变。
- 本阶段执行授权不包含 Git 提交、冻结 tag、生产实现或真实 Provider 接入。

## 6. 后续验证责任

| 事项 | 责任阶段 |
|---|---|
| 真实网络出口、代理、DNS、Socket Peer | 后续真实环境/集成验证 |
| 真实 SIGKILL 与持久化恢复 | 后续子进程/崩溃恢复验证 |
| 真实 Ollama / DeepSeek 工具调用 | 后续真实 Provider 阶段 |
| 生产 Provider/Adapter/ModelRouter 实现 | P6 及后续授权 |
| 全量 `npm test` 回归 | 由独立回归任务执行 |

**本报告只证明 Mock/静态契约可执行性，不证明真实 Provider 能力。**
