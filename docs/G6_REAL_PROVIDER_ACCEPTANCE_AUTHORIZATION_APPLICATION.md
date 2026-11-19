# G6 真实 Provider 与安全边界门禁设计（草案）

> 日期：2026-11-19
> 状态：**G6 总体门禁设计草案；不构成 G6.0–G6.6 整体授权；G6.0 另行申请；真实 Provider、真实网络、凭据和生产实现均未授权。**
> 前置状态：G1 / G2 / R4–R7 / G4.5 / G5 均 PASS / CLOSED
> 目的：定义 G6 总体门禁，重新回答“真实模型、真实网络、真实凭据和安全边界是否可用”，不继承 R8 的 Mock/Static 结论
> G6.0 独立申请：`docs/G6_0_SCOPE_AND_THREAT_MODEL_AUTHORIZATION_APPLICATION.md`

## 1. 当前状态

| 项 | 状态 |
|---|---|
| P1 / P2 设计冻结 | CLOSED |
| G1 / G2 | PASS / CLOSED |
| G3 / R4–R6 | PASS / CLOSED |
| G4 / R7 | PASS / CLOSED |
| G4.5 | PASS / CLOSED |
| G5 / R8 | PASS / CLOSED |
| G6 | **未授权；本申请对象** |
| 真实 Provider | 未接入 |
| 真实网络 / 凭据 | 未授权 |
| 生产实现 | 未授权 |
| 发布安全门禁 | 未启动 |

R8 的 56/56 observed PASS 只证明 test-only Mock/Static 层级，不证明真实 Provider。

## 2. G6 要回答的问题

G6 不是重复 R8，而是回答：

1. 真实 Ollama 本地模型能否稳定完成单文件 Agent 编辑闭环；
2. 真实 DeepSeek 云端模型能否在显式 cloud-allowed 下完成同一闭环；
3. local-only 任务是否在任何失败、重试、恢复路径下都不产生云端出站；
4. Provider 凭据、Approval Token、用户文件内容是否不进入 Prompt/日志/遥测/UI；
5. 真实超时、429/5xx、取消、断连、SIGKILL、重连是否不重复执行、不伪造成功；
6. 真实模型产生的 ToolCall 是否仍由 Kernel 授权、执行、验证、恢复；
7. 50+ 场景、150+ 记录是否达到按 Provider/类别分别定义的阈值；
8. 发布安全门禁是否独立通过，而不是被 Provider 成功掩盖。

## 3. G6 分阶段门禁

### G6.0 范围与威胁模型

必须冻结：

- 真实环境矩阵：Ollama 本地、DeepSeek 云端；
- local-only / cloud-allowed 路由边界；
- 凭据存储：Windows DPAPI（CurrentUser）；
- 网络证据：loopback、DNS、Socket Peer、代理、重定向、零出站；
- 真实模型测试集的 Provider/类别/阈值；
- 失败样本排除规则；
- 发布安全门禁独立边界。

退出条件：范围、威胁模型、证据格式、阈值、签字人全部冻结；不执行真实模型。

### G6.1 环境就绪

必须证明：

- Ollama 本地 Endpoint 可复现；
- DeepSeek 测试凭据存在且不进入仓库/日志；
- DPAPI/SecretStore 读写、轮换、损坏拒绝；
- 网络出口控制与连接监测可观测；
- 真实测试目录、版本、时间、成本记录可追溯。

退出条件：环境就绪证据包；未执行完整模型任务。

### G6.2 Ollama 本地真实闭环

范围：

```text
open → propose → review → apply → verify → save
```

要求：

- 真实模型产生 ToolCall；
- 模型不能自行批准 Apply/Save；
- 参数错误、未知工具、超时、预算耗尽安全停止；
- 失败不产生第二次 Version/Receipt；
- local-only 下零云端出站；
- 真实 UI 可操作。

退出条件：本地真实闭环通过；仍不授权 DeepSeek。

### G6.3 DeepSeek 云端

单独授权，单独环境，单独凭据。

要求：

- 显式 cloud-allowed；
- local-only 任务绝不转云端；
- Token 不进入模型上下文、日志、前端存储；
- 云端失败不静默切换；
- 真实版本/Endpoint/参数/Schema 记录。

退出条件：DeepSeek 单文件闭环通过；不自动授权生产实现。

### G6.4 真实模型测试集

- 50+ 场景；
- 150+ 记录；
- 按 Provider/类别分别统计；
- 固定 fixture；
- 失败样本保留；
- 阈值按 P1/P2 设计冻结；
- 不足样本返回 `INSUFFICIENT_SAMPLE`，不得用总数掩盖。

退出条件：测试集通过；报告明确 Provider/类别/失败分类/成本/版本。

### G6.5 安全与失败边界

必须覆盖：

- Approval Token 日志/错误/遥测/导出；
- API Key 存储、脱敏、轮换；
- local-only 零出站五层证据；
- ToolResult 注入不改变权限；
- 取消/Claim 线性化；
- Provider 超时/断连/SIGKILL/重连不重复执行；
- ResultVerifier 不认可模型伪造成功；
- 诊断包脱敏。

退出条件：安全/失败证据通过；发布安全门禁仍需独立签字。

### G6.6 G6 最终验收

只有 G6.0–G6.5 全部通过，才可签 G6。

G6 通过不自动授权：

- 生产 Provider 实现；
- 发布；
- C4、多文件、Office/PDF/图片；
- 真实用户数据迁移；
- 发布安全门禁。

## 4. 证据要求

每个 G6 批次必须有：

- 真实环境标识；
- Provider/模型/Endpoint/协议版本；
- 请求/响应 ID；
- ToolCall 身份与 payload hash；
- Approval/Claim/Receipt/Version；
- 网络出口证据；
- 凭据不泄漏证明；
- 失败样本与排除理由；
- 真实耗时/成本；
- 签字与时间；
- 不得使用 Mock 证据替代。

## 5. 明确不做

- 不在 G6 授权前接真实 Provider；
- 不在 G6 中修改 P1/P2 冻结设计；
- 不把 R8 Mock/Static 结果当成 G6 证据；
- 不把 Provider 成功率当产品承诺；
- 不打开 C4/Office/PDF/图片/多文件；
- 不把发布安全门禁合并进 G6；
- 不自动进入 P6 生产实现。

## 6. 总体门禁边界（非本次授权）

本文件是 G6 总体门禁设计，不是 G6.0–G6.6 的整体授权申请。

逐阶段授权：

| 阶段 | 授权性质 | 是否接真实 Provider |
|---|---|---|
| G6.0 | 范围、威胁模型、证据格式、阈值、失败分类冻结 | 否 |
| G6.1 | 环境准备、DPAPI/SecretStore、出口监测；使用测试用假凭据 | 否 |
| G6.2 | Ollama 本地真实闭环 | 是，仅本地 |
| G6.3 | DeepSeek 云端真实闭环 | 是，单独授权 |
| G6.4 | 真实模型测试集 | 是，按 Provider 分别授权 |
| G6.5 | 真实环境安全与失败边界 | 是，按测试类型授权 |
| G6.6 | 独立最终验收 | 汇总证据，不自动授权生产/发布 |

本次只申请 G6.0：

```text
docs/G6_0_SCOPE_AND_THREAT_MODEL_AUTHORIZATION_APPLICATION.md
```

未获 G6.0 书面批准前：

- 不接 Ollama/DeepSeek；
- 不使用真实凭据；
- 不做真实网络出口测试；
- 不写生产 Provider/Adapter/ModelRouter；
- 不进入 P3–P6；
- 不 commit/tag/push 真实环境证据。

G6 必须是新的独立门禁，不能继承 R8 的 Mock/Static PASS。
