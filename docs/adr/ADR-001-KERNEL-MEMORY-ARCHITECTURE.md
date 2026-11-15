# ADR-001：Kernel 上下文与记忆架构

- 状态：Accepted（架构基线；R1.1 不改代码）
- 日期：2026-11-15
- 决策范围：Global / Project / Task / Session Context，Evidence Store，Runtime Working State
- 相关：`docs/KERNEL_ARCHITECTURE_V1.4.md`、`docs/adr/ADR-002-MULTIFORMAT-INGESTION.md`、`src/core/memory-service.js`、`src/core/context-manager.js`、`src/core/pending-disambiguation.js`

## 1. 背景

StartNight 已经有：

- 项目级 Memory（`memories.scope=project`）
- 受控 Memory 写入、去重、冲突、supersede、taint
- 项目级 Evidence（chunks / citations / tool_calls / runs / audit）
- Session 级短期状态（Pending、lastSearch、lastOpen）
- 项目历史（lastRoot / recent projects）

但这些能力没有形成明确的“记忆归属、可信度、使用授权”契约。直接引入“全局记忆”会导致三个风险：

1. 把项目事实带进其他项目；
2. 把执行状态（候选、pending、工具变量）错误地跨 Session 继承；
3. 模型自己制造事实、自评可信、写入长期记忆。

本 ADR 固定长期架构；R1.1 保持严格 Session 隔离，不新增记忆存储。

## 2. 决策摘要

1. 采用四类上下文归属：**Global / Project / Task / Session**。
2. **Evidence Store** 与 **Runtime Working State** 不是上下文归属层，不参与“记忆层”对称建表。
3. 使用 **MemoryResolver** 作为 Kernel 合约；它只解析记忆，不解析 Evidence。
4. Evidence 由独立的 Evidence Retriever 按项目权限检索；Runtime 的 ContextAssembler 合并 MemoryPacket + EvidencePack。
5. 记忆写入与读取分离：Agent/Tool 只能产生候选；候选必须经来源校验、Scope 分类、信任/冲突检查和用户批准，才能进入 Project/Global Memory。
6. 冲突优先级：
   - 安全/权限/系统规则
   - 当前用户明确指令（本轮生效，不自动持久化）
   - Task/Session 临时约束
   - Project 决策
   - Global 偏好
7. R1.1 不实现 Global Memory；下一步只实现 Project Memory 跨 Session 只读恢复。
8. 当前项目库内的 `scope=global` 不是真正的跨项目全局记忆，不得对外宣称或依赖。

## 3. 上下文归属模型

| 层 | 所有者 | 跨 Session | 生命周期 | 存储域 |
|---|---|---|---|---|
| Global Context | 用户 | 是，跨项目需授权 | 长期 | 独立用户级存储 |
| Project Context | 项目 | 同项目是 | 项目生命周期 | 项目数据库 |
| Task Context | 任务 | 任务生命周期内 | 任务/执行生命周期 | 项目数据库（未来 Task 记录） |
| Session Context | 会话 | 否 | 会话生命周期 | Runtime 内存 |
| Evidence Store | 项目 | 按项目权限检索 | 持久化 | 项目数据库 |
| Runtime Working State | 当前执行 | 否 | 任务/会话 | Runtime 内存 |

> 结论：不是五套数据库。推荐三个存储域：
> 1. 项目库：Project/Task Memory、Evidence、Runs/Jobs；
> 2. 用户级存储：Global Memory；
> 3. Runtime 内存：Session/Working State。

## 4. MemoryResolver 合约

### 4.1 请求

```ts
type MemoryLayer = 'global' | 'project' | 'task' | 'session';

interface MemoryResolveRequest {
  question: string;

  projectId: string;
  sessionId: string;
  taskId?: string;

  layers: MemoryLayer[];
  budget: number;              // token/char budget, 不是条目数

  allowGlobal: boolean;        // 默认 false；用户按轮开启
  allowCrossProjectItems: boolean; // 默认 false
  purpose: 'answer' | 'plan' | 'execute';
  sensitivity: 'L1' | 'L2' | 'L3';
}
```

`allowEvidence` **不放在 MemoryResolveRequest**。Evidence 不是 Memory，应由 EvidenceRetriever 独立解析。

### 4.2 结果

```ts
type MemorySourceType = 'user_explicit' | 'run_outcome' | 'evidence' | 'imported';
type MemoryTaint = 'trusted' | 'untrusted';

interface MemoryItem {
  id: string;
  layer: MemoryLayer;

  content: string;

  sourceType: MemorySourceType;
  sourceRef?: string;          // runId / messageId / filePath / importId
  originProjectId?: string;    // 该记忆最初来自哪个项目

  confidence: number;          // 内容置信度，不等于信任
  taint: MemoryTaint;          // 来源信任/污染标记
  stale: boolean;
  staleReason?: string;

  status: 'active' | 'proposed' | 'superseded' | 'archived';
  createdAt: number;
  expiresAt?: number;
}

interface MemoryPacket {
  items: MemoryItem[];

  byLayer: Record<MemoryLayer, number>;

  omitted: Array<{
    layer: MemoryLayer;
    memoryId?: string;
    reason:
      | 'budget'
      | 'stale'
      | 'tainted'
      | 'global-disabled'
      | 'cross-project-denied'
      | 'superseded'
      | 'permission'
      | 'not-relevant';
  }>;

  manifest: {
    resolvedAt: number;
    projectId: string;
    sessionId: string;
    taskId?: string;
    counts: Record<string, number>;
  };

  decisionTrace: Array<{
    memoryId: string;
    decision: 'included' | 'excluded';
    reason: string;
    reasonCode: string;
  }>;
}
```

### 4.3 读写分离

```text
Conversation / Agent / Tool
        │
        ▼
Memory Candidate
        │
        ▼
Source Validation       ← 来源、taint、敏感级别
        │
        ▼
Scope Classification    ← global / project / task / session
        │
        ▼
Trust & Conflict Check  ← confidence、stale、supersede
        │
        ▼
Proposed Memory
        │
   User Approval
    │         │
 approve      reject
    │         │
Memory Store   Discard
```

约束：

- Agent/模型不得直接写入 Global/Project Memory。
- 自动提取只能生成 `proposed`。
- `proposed` 默认不参与 MemoryResolver。
- 来自文件、网页、工具输出的内容保持 `untrusted`，即使 confidence 很高。
- 用户明确表达也不自动变成永久记忆；需 Scope 分类与批准。
- 读取与写入是两套独立机制。

## 5. 冲突与优先级

正式优先级：

1. 安全/权限/系统规则（不可被任何记忆或指令覆盖）
2. 当前用户明确指令（本轮有效，不自动持久化）
3. Task / Session 临时约束
4. Project 决策
5. Global 偏好

规则：

- 高优先级可以覆盖低优先级**行为**，不能绕过 Scope、权限、安全和敏感级别。
- Project 决策与 Global 偏好冲突时，Project 胜出，并在 decisionTrace 记录。
- 当前指令不得静默改写 Global/Project 记忆；如用户要求“以后都这样”，走显式记忆提升。
- 过期、superseded、stale 的记忆不得进入 Context，除非用户显式查看历史。

## 6. 当前实现映射与差距

| 能力 | 现状 | 差距 |
|---|---|---|
| Project Memory | `memories.scope=project`，项目库 | 可跨 Session 读取，但 Runtime 尚未按层提供 manifest |
| Session Memory | 表有 `scope=session`/`chat_id` | Runtime 未传 sessionId/scopes；当前只用到 project/global |
| Global Memory | 表有 `scope=global`，但查询仍带 `project_id` | **不是实际跨项目全局记忆**；不能作为 L5 使用 |
| Task Context | 无 Task 实体 | Run/Job 可作基础，需另立 Task 合约 |
| Session/Working State | Pending/lastSearch/lastOpen 内存态 | 正确；不要落库 |
| Evidence | chunks/citations/tool_calls/runs/audit | 与 MemoryResolver 分离，尚未结构化 EvidencePack 权限 |
| 记忆可见性 | 回答可显示使用过的内存条目 | 缺按层的 counts/omitted/decisionTrace |
| 写入治理 | 有 proposed/approve/supersede/taint | 缺 Global 提升审批、来源引用、过期策略 |

## 7. UI 契约

每次回答由 Runtime 返回 Context Manifest，不由模型自述：

```json
{
  "counts": { "session": 2, "project": 1, "global": 1, "evidence": 4 },
  "items": [
    {
      "layer": "project",
      "content": "R1.1 连续对话测试已完成",
      "source": "run:...",
      "confidence": 0.9,
      "stale": false
    }
  ],
  "omitted": [
    { "layer": "global", "reason": "global-disabled" }
  ]
}
```

UI 必须提供：

- 查看“当前回答使用了哪些上下文”；
- 查看来源、置信度、taint、stale；
- 本次对话关闭 Global；
- 查看/撤销已提升记忆；
- 不展示原始密钥或敏感内容。

## 8. 路线图与验收顺序

| 阶段 | 工作 | 验收 |
|---|---|---|
| R1.1 | 保持严格 Session 隔离 | 现有 218/218 与连续对话测试不回退 |
| R1.2 | Project Memory Resolver 只读 | 新 Session 可读项目决策/最近进展；不继承 pending/搜索/工具状态 |
| R1.3 | Task Context + Run/Job | “继续昨天的工作”显式创建新 Task/Session；旧 Run 只读 |
| R1.4 | Global Memory | 独立用户级存储；默认关闭或仅偏好；跨项目读取需授权 |
| R1.5 | Memory Promotion | Session→Project→Global 显式提升、撤销、冲突 |
| R1.6 | Memory UI | 上下文 manifest、来源清单、关闭/撤销、审计 |
| R2.0 | 自动记忆提取 | 只生成 proposed；用户确认后才进入长期记忆 |

依赖顺序不可颠倒：先 Project 只读，再 Task，再 Global，最后自动提取。

## 9. 风险与未决问题

1. Global Memory 的存储格式、加密、备份/导出/同步策略未定。
2. Task 实体和生命周期需要 Schema 决策；R1.1 不改。
3. stale 判定需要 sourceRef 的版本/hash 依赖，不能只靠时间。
4. 跨项目 Evidence 权限模型未定；默认禁止。
5. 用户如何在 UI 中安全地“提升为 Global”需要专门设计。
6. Global 记忆中的项目事实可能造成跨项目泄漏，必须默认拒绝或脱敏。
7. 记忆读取审计（谁在何时读了哪条记忆）是否持久化未定。

## 10. 非目标

- 不在 R1.1 实现 Global Memory。
- 不建立五套数据库。
- 不把 Pending/lastSearch/lastOpen 持久化或跨 Session。
- 不让模型自动写入长期记忆。
- 不把 Evidence 混入 MemoryResolver。

## 11. 决策

**接受本架构作为 Kernel Memory 的长期基线，但 R1.1 不实施。**

下一阶段只做 **Project Memory 跨 Session 只读恢复**，并先以 MemoryResolver/MemoryPacket 合约和 Context Manifest 为设计边界；Global Memory、Task Context、自动提取按路线图后置。
