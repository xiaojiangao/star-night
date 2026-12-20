# StarNight 统一注册中心、对等契约联调与主从协同设计规范（V1）

> **范围锁定**：本文档仅覆盖 **场景 1（跨 Agent 对等契约联调）**、**场景 2（以 StarNight 为主的多机协同）** 与 **场景 3（类 Nacos 统一注册中心）**。**分布式算力 / GPU 推理卸载（场景 4）** 暂不纳入本期。
> **非侵入原则**：所有代码作为独立新增模块落在 `src/core/registry/`，不修改既有 `src/core/` 与 `src/web/` 文件；默认零外部依赖，随桌面客户端开箱即用。

## 1. 架构决策与边界

### 1.1 为什么暂不拆独立仓库
- 当前阶段优先保持单仓库（Monorepo / 模块边界），避免双倍发版与联调成本。
- 所有存储与通知能力通过统一的 `RegistryStore` 语义暴露（`register / heartbeat / deregister / query / subscribe`）；默认使用内存实现 `LocalRegistryStore`（后续可扩展 SQLite 或 `NacosAdapter` / `ConsulAdapter`），上层业务无需修改。
- **拆分触发条件**：出现 2 个以上完全独立团队/产品共用同一注册中心，或需要 7×24 常驻云端服务。

### 1.2 三层解耦模型

| 层级 | 模块 | 职责 | 借鉴来源 |
| --- | --- | --- | --- |
| **层 3（底座）** | `registry-store.js` | 注册、心跳、健康衰减、能力标签与变更订阅 | Nacos / Consul 语义 |
| **层 1（对等联调）** | `contract-session.js` | 冻结契约、校验结构化诊断单、追踪“各自改自己”轮次直到全绿 | OpenAPI / 契约测试 + MCP 自纠正错误 |
| **层 2（主从协同）** | `task-coordinator.js` | 以主 StarNight 为 Coordinator，按标签与数据本地性派单、管理租约与产物引用 | A2A 1.0 Task 生命周期 |
| **数据引用** | `artifact-ref.js` | 不可变 SHA-256 内容寻址引用（控制面与数据面分离） | HDFS / 对象存储 CAS 理念 |

### 1.3 大数据 DFS 理念取舍
- **采用（4 项）**：
  1. **控制面与数据面分离**：注册中心与任务消息只传 `ArtifactRef`（`uri + sha256 + sizeBytes`），不塞大文件正文。
  2. **内容寻址（CAS）+ 不可变版本**：契约和产物用 SHA-256 指纹锁定，杜绝静默覆盖或“两边测的不是同一版契约”。
  3. **数据本地性调度（Data Locality）**：优先把任务派给已经拥有目标数据/环境的节点（`preferredTags` / `dataKeys` 匹配）。
  4. **写租约（Lease）+ 心跳超时回收**：同一写入键（`resourceKey`）同一时刻只允许一个活跃任务持有租约；心跳/租约超时自动回收重派。
- **不采用（3 项）**：64MB/128MB 固定块切分、多副本强一致复制（Quorum/Paxos）、分布式 POSIX 文件锁。

## 2. 安全硬边界

1. **默认不信任**：所有新注册条目强制 `trust: 'unverified'`；须经真调用探测（而非仅 `200 OK` Agent Card）并由调用方显式升级为 `verified` / `trusted`。
2. **对等联调不转移控制权**：外部 Agent **永远没有**本机仓库写权限或记忆读取权；只允许交换冻结契约与通过 schema 约束的结构化 `diagnosticIssues`。
3. **防止提示词注入与自由文本越权**：`diagnosticIssues` 拒绝夹带未声明字段的超长自由文本指令，只接受枚举化的错误码、路径与期望/实际值描述。
4. **终态不可重开**：对齐 A2A 1.0，`COMPLETED / FAILED / CANCELED / REJECTED` 不可直接重开；追改必须新建 Task 并沿用同一 `contextId`。
5. **审批决策本地留存**：`INPUT_REQUIRED / AUTH_REQUIRED` 仅表示等待态；真实审批与 L3 / 不可逆动作拦截仍由本地 Runtime 与 IPC 硬护栏执行。

## 3. 状态机定义

### 3.1 注册节点健康度
- `online`：`now - lastHeartbeatAt <= degradedAfterMs`（默认 30s）
- `degraded`：`degradedAfterMs < delta <= offlineAfterMs`（默认 90s）
- `offline`：`delta > offlineAfterMs`

### 3.2 对等契约联调（场景 1）
`draft` → `negotiating` → `testing` → `fixing_local` → `retesting` → `passed`
- 任何阶段若契约发生变更，**必须先退回 `negotiating` 重新冻结哈希**。
- 超过 `maxRounds`（默认 5）或标记契约冲突，强制进入 `conflict_escalated`，交由双方人类拍板。

### 3.3 主从协同任务（场景 2，对齐 A2A 1.0）
- 活跃态：`SUBMITTED`、`WORKING`
- 中断等待态：`INPUT_REQUIRED`、`AUTH_REQUIRED`
- 终态：`COMPLETED`、`FAILED`、`CANCELED`、`REJECTED`

## 4. 后续接入路线
1. 用 `LocalRegistryStore` 替换现有 `DockingDialog` 的扁平列表，升级为“节点与工具（注册中心）”+“联调会话（契约）”双视图。
2. 局域网/Tailscale 内接入 2 台电脑的 `worker-node` 心跳与产物直传（HTTP + SHA-256 校验）。
3. 接入真实 OpenAPI / MCP Schema 契约测试器，跑通两个独立本地目录模拟的“双边各自改代码 → 全绿”。
