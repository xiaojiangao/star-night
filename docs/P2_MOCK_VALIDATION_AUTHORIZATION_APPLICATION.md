# P2 Mock 与静态契约验证授权申请

> 日期：2026-11-18
> 状态：**申请草案；未授权执行；未创建 Provider 实现；未连接真实 Provider。**
> P1 基线：tag `provider-gate-p1-frozen` → `ceeed35`
> P2 基线：tag `provider-gate-p2-frozen` → `3861675`；设计提交 `e4f1559`（v2.3.3）
> 变更控制：不修改 P1/P2 冻结文件；发现契约问题走独立变更提案。

## 1. 申请目的

把已冻结的 P2 契约转化为可执行、可复核的工程证据。

本申请只覆盖：

- P2-C-01～P2-C-56 的可执行验证项转化；
- Mock Provider 与静态契约验证；
- 证据记录、失败处理与退出条件。

本申请不覆盖：

- Provider/Adapter/ModelRouter 生产实现；
- 真实 Ollama/DeepSeek 接入、凭据或网络；
- P3～P6；
- 发布安全门禁；
- C4、Office/PDF/图片、多文件 Agent。

## 2. 三个独立判断

| 判断 | 当前状态 | 证明方式 |
|---|---|---|
| 设计正确性 | P2 已冻结 | P2 设计评审与冻结记录 |
| 契约可执行性 | 未验证 | 本阶段 Mock/静态契约验证 |
| 真实模型能力与稳定性 | 未验证 | 后续真实 Provider 测试，独立授权 |

不得把三者合并成“Provider 集成完成”。

## 3. 申请授权范围

### 3.1 允许（执行获批后）

- 将 P2-C-01～P2-C-56 转化为可执行测试项。
- 建立仅用于测试的 Mock Provider、Mock Transport、静态扫描与夹具。
- 执行 Mock/静态契约验证，记录 PASS/FAIL/BLOCKED、`verification_level`、`claim_scope` 与证据。
- 对照 P1/B2/B3/B4.4/C3.1 做静态兼容性检查。
- 修改测试目录与验证文档；不修改 P1/P2 冻结文件。

### 3.2 禁止

- 创建或修改生产 Provider/Adapter/ModelRouter 实现。
- 连接 Ollama、DeepSeek 或其他真实 Provider。
- 使用真实凭据或发起真实网络请求。
- 修改 P1/P2 冻结文件。
- 启动 P3～P6。
- 将 Mock 验证通过表述为真实模型已验证。
- 创建 P2 验证冻结 tag（除非另行批准）。

## 4. 测试矩阵

| 域 | P2-C 用例 |
|---|---|
| 接口与权限 | C-01、C-02、C-25 |
| ToolCall 身份与幂等 | C-06、C-07、C-08、C-22、C-33、C-41、C-47 |
| Schema Snapshot | C-21、C-37 |
| 能力声明 | C-16、C-17、C-24 |
| 适配与协议 | C-03、C-04、C-05、C-09、C-10、C-18、C-26、C-28、C-30、C-31、C-36、C-50 |
| Locality | C-13、C-14、C-32、C-42、C-43 |
| 重试/错误/熔断 | C-12、C-44、C-45、C-48、C-51、C-52 |
| 恢复 | C-11、C-15、C-29、C-46、C-53、C-54、C-55、C-56 |
| 参数/usage/deadline | C-34、C-35、C-49 |
| 持久化/证据 | C-19、C-20、C-23、C-27、C-38、C-39、C-40 |

本矩阵共 **10 个域**，覆盖 P2-C-01～P2-C-56。C-22 是独立权限边界用例：Adapter 不得执行幂等读回，只有 Kernel 可以执行；不得以 C-06、C-07 或 C-33 间接覆盖替代。

详细预期以 P2 设计 §10 与 §14～§23 为准；本表只定义执行分组。

## 5. 证据格式

每条用例必须记录：

```text
case_id             P2-C-XX
design_version      v2.3.3 / e4f1559
test_commit         执行时 Git commit
environment         OS、Node、Mock profile、静态工具版本
preconditions       初始数据库/文件/Mock 状态
steps               可复现步骤
expected            来自 P2 设计的预期
actual              实际结果
result              PASS | FAIL | BLOCKED
verification_level  static | mock | subprocess | network | real_provider
claim_scope         design_contract | mock_behavior | runtime_behavior | real_environment
failure_class       契约缺陷 / 测试缺陷 / 环境限制 / 未执行
evidence_paths      日志、DB 快照、Mock transcript、静态扫描输出
timestamp           UTC
reviewer            复核人
```

规则：

- `PASS` 只对实际执行的 `verification_level` 与 `claim_scope` 有效。
- Mock/静态 PASS 不得升级表述为真实网络、真实进程崩溃恢复或真实 Provider 验证。
- 证据不得包含真实凭据、Approval Token 或未脱敏用户文件内容。
- 失败样本必须保留；删除或反复重跑以掩盖失败不算通过。
- Mock transcript 必须能对应到具体 case_id 与 design_version。
- BLOCKED 必须写明原因、责任阶段与后续验证方式。

本阶段允许实际执行的 `verification_level` **仅为 `static` 和 `mock`**。`subprocess`、`network`、`real_provider` 仅作为后续阶段证据分类预留，不构成本次授权；未经独立授权不得执行对应验证。

### 5.1 层级与主张范围示例

| 用例 | 本阶段可能得到的证据 | 不得声称 |
|---|---|---|
| C-42 | Mock/静态检查通过 | 真实代理出口安全 |
| C-43 | Mock 连接目标校验通过 | 真实 Socket Peer 绑定安全 |
| C-46 | Mock 请求状态与恢复逻辑通过 | 真实 SIGKILL 恢复通过 |
| C-53～C-56 | Mock 状态机与事务逻辑通过 | 真实子进程崩溃窗口全部通过 |

## 6. 失败处理

- FAIL：阻断本阶段退出；保留证据；不得删除失败记录。
- 契约缺陷：走独立变更提案，不得直接修改 P1/P2 冻结文件。
- 测试缺陷：修复测试后重跑，并保留前后证据。
- BLOCKED：不计为 PASS；必须写明 Mock 限制或后续真实环境验证阶段。
- 安全类 FAIL 立即停止：未授权执行、Approval 绕过、Claim/身份冲突绕过、Locality 出站、第二套执行/恢复机制。
- 不得用 Mock PASS 替代真实 Provider 测试。

## 7. Mock 验证边界

| 类别 | Mock/静态可完全验证 | 需后续真实环境证据 |
|---|---|---|
| 接口结构/权限 | 是 | 否 |
| ToolCall 身份/hash/幂等 | 是 | 否 |
| 能力三层交集 | 是 | 模型能力需真实证据 |
| 适配归一/错误映射 | 是 | Provider 方言需真实证据 |
| Retry/Circuit Breaker 状态机 | 是 | 真实 429/5xx 行为需后续证据 |
| Locality 路由/policy | 是 | **C-42/43 的 DNS、Socket Peer、代理出口需真实网络证据** |
| Provider Turn 持久化恢复 | 部分 | **C-46/53～56 的 SIGKILL/进程恢复需真实子进程证据** |
| 真实模型工具调用稳定性 | 否 | 后续真实 Provider 阶段 |

因此，C-42、C-43、C-46、C-53～C-56 即使 Mock/静态通过，也只能标记为“设计层 Mock PASS”，不得宣称网络出口或崩溃恢复已通过运行验证。

## 8. 退出条件

1. P2-C-01～P2-C-56 全部有结果：PASS / FAIL / BLOCKED。
2. 安全类用例 0 FAIL。
3. 未发现第二套授权、Claim、执行、写入或恢复机制。
4. BLOCKED 用例有明确原因、责任阶段与后续验证计划。
5. 证据完整、可复核、无敏感信息；每条 PASS 明确标注 `verification_level` 与 `claim_scope`。
6. 评审签字。
7. 未修改 P1/P2 冻结文件，未创建生产实现，未连接真实 Provider。

安全关键用例若为 `BLOCKED`，不得将本阶段判定为完整验证通过。可以完成本阶段文档和已授权验证工作，但最终状态必须标记为 `PARTIAL` 或 `BLOCKED`，并保留后续验证责任。安全关键用例必须在其获准验证层级取得 `PASS`，才可宣告相应安全验证目标通过。

Mock/静态验证通过只表示契约可执行性得到初步证据，不表示真实模型可用。

## 9. 授权状态

| 事项 | 当前状态 |
|---|---|
| P1 设计冻结 | 已冻结 |
| P2 设计冻结 | 已冻结 |
| 验证范围/矩阵/证据格式设计 | 本申请草案，待评审 |
| Mock/静态契约验证执行 | ❌ 未授权 |
| 测试专用 Mock/夹具代码 | ❌ 未授权（执行获批后允许） |
| 生产 Provider/Adapter/ModelRouter 实现 | ❌ 未授权 |
| 真实 Provider / 凭据 / 网络 | ❌ 未授权 |
| P3～P6 / 发布安全门禁 | ❌ 未启动 |

## 10. 申请结论

请求批准：

1. 本验证范围、矩阵、证据格式、失败处理与退出条件；
2. 在后续独立授权步骤中执行 P2 Mock/静态契约验证；
3. 执行期间只允许测试代码与验证文档变更，不允许生产 Provider 实现。

本申请不构成 Mock/静态验证执行授权，也不构成 Provider 实现或真实接入授权。
