# P2 Provider 接口契约 — 正式设计冻结记录

> 日期：2026-11-18
> 状态：**P2 设计冻结已批准；仅冻结设计契约；未运行验证；未授权实现或真实 Provider。**
> 设计基线提交：`e4f1559`（`docs：P2 Provider 契约 v2.3.3 设计冻结`）
> 设计版本：v2.3.3
> P1 基线：tag `provider-gate-p1-frozen` → `ceeed35` → 设计冻结提交 `c7d925b`
> 评审记录：`docs/P2_PROVIDER_CONTRACT_FREEZE.md`（`42eb73a`）

## 1. 冻结决定

| 项 | 内容 |
|---|---|
| 决策 | ☑ 批准 P2 设计冻结 |
| 评审人 | xiaojiangao |
| 日期 | 2026-11-18 |
| 冻结对象 | P2 Provider Contract v2.3.3 |
| 冻结范围 | Provider 接口、能力声明、适配边界、Locality 接线、流式/恢复/重试契约、问题追溯矩阵 |
| 不包含 | Mock/静态契约验证、Provider 实现、真实 Provider 接入、P3～P6、发布安全门禁 |

正式意见：

> 同意 P2 Provider Contract v2.3.3 通过正式设计冻结评审。冻结只代表 Provider 契约设计完成，不代表运行验证通过，也不授权 Provider 实现或真实 Provider 接入。后续 Mock/静态契约验证、实现与真实接入必须分别申请授权。

## 2. 机械性收口检查

| # | 检查项 | 结果 |
|---|---|---|
| 1 | §8.5、P2-C-53、P2-C-54、Q-02、§0.5、§18 的 CAS 文本一致 | 通过 |
| 2 | §22 的 G-01～G-04 保持设计关闭 | 通过（4/4） |
| 3 | §23 追溯矩阵覆盖 CAS 修订（R-04 → P2-C-53、P2-C-54） | 通过 |
| 4 | P1 冻结文件未修改；P1 tag 仍指向 `ceeed35` | 通过 |
| 5 | 工作区仅预期设计文件变更；`git diff --check` 通过 | 通过 |

## 3. 验证结果与定性

| 验证项 | 结果 | 能证明什么 |
|---|---|---|
| `npm test` | 622/622 PASS | 现有全量测试无回归 |
| `npm run test:docs` | 21/21 PASS | 文档测试通过 |
| `npm run arch:lint` | PASS | 架构静态检查通过 |
| `git diff --check` | clean | 差异格式检查通过 |
| Mock / 静态契约验证 | 未执行 | 尚无运行级 Provider 契约验证证据 |
| 真实 Provider | 未接入 | 无真实模型通信证据 |

**结论：以上结果支持设计冻结，不构成 Provider 契约运行验证通过。**

## 4. 冻结边界

冻结内容：

- Provider 接口与 Shared Provider Execution Policy；
- ToolCall 身份、Kernel payload_hash 与幂等裁决边界；
- Schema Snapshot 权威链与三层能力声明；
- Ollama / OpenAI-compatible 适配边界；
- Locality 出口事实、代理、DNS、Socket Peer、连接池与 TLS 约束；
- v1 流式范围与 ToolCall 完整性；
- 错误映射、重试预算、Circuit Breaker、Provider Turn 恢复；
- B/C/R/Q/F/G 决策与 P2-C-01～P2-C-56 验证用例定义。

不冻结：

- P3 Mock/静态契约验证执行；
- Provider/Adapter/ModelRouter 实现；
- P3～P6；
- 真实 Ollama/DeepSeek 接入、凭据或网络；
- 发布安全门禁；
- C4、Office/PDF/图片、多文件 Agent。

## 5. 落库记录

| 项 | 内容 |
|---|---|
| 设计冻结提交 | `e4f1559` |
| 冻结记录提交 | 本提交 |
| 冻结 tag | `provider-gate-p2-frozen`（指向本记录提交） |
| 分支 | `m0a-runtime` |
| P1 tag | `provider-gate-p1-frozen` → `ceeed35` |
| 新 P2 tag | `provider-gate-p2-frozen` |

## 6. 当前授权状态

| 阶段 | 状态 |
|---|---|
| P1 设计冻结 | 已冻结 |
| P2 设计冻结 | ✅ 已批准（本记录） |
| P2 Mock/静态契约验证 | ❌ 未授权 |
| P3～P5 | ❌ 未批准/未启动 |
| P6 Provider 实现 | ❌ 未授权 |
| 真实 Provider / 凭据 / 网络 | ❌ 未授权 |

下一阶段必须单独申请 Mock/静态契约验证授权；验证通过后，才讨论实现与真实 Provider 接入。
