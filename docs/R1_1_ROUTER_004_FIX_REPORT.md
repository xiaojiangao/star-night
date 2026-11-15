# R1.1-ROUTER-004：会话级消歧状态与指代解析

> 日期：2026-11-15  
> 状态：最小闭环已实施并通过自动化 + 真实 DeepSeek 验收  
> 范围：Runtime 短期交互状态；不改 RAG，不改 Schema，不新增 Agent  
> 前置：`docs/R1_1_ROUTER_AUDIT.md`、`docs/R1_1_ROUTER_FIX_REPORT.md`、`docs/R1_1_SCOPE_FIX_REPORT.md`  
> 证据：`D:\AI workspace\R1_EVIDENCE_20261115\ROUTER-002\acceptance\`

## 0. 问题

第一轮 `t.md写了什么` 正确返回 `AMBIGUOUS` 和候选列表。  
第二轮用户输入 `第一个`，系统却把它当作全新问题重新进入 RAG，返回无关证据。

这不是文件发现或 Scope 问题，而是 Runtime 没有保存“上一轮正在等待用户选择哪个文件”的短期状态。

## 1. Pending Disambiguation

新增内存态：

`src/core/pending-disambiguation.js`

```text
PendingDisambiguationStore
  id / projectId / sessionId / intent / target
  candidates[{ index, path, status, fileId }]
  createdAt / expiresAt (10 min) / status
```

生命周期：

- `PENDING` → `RESOLVED` / `CANCELLED` / `EXPIRED`
- 只存在内存，不写数据库；重启丢失，符合“短期工作状态”定位
- key = `projectId::sessionId`，不同会话不能互相继承候选
- 新会话 / 新项目 / `newChat` 生成新的 `sessionId`
- 新的无关问题会取消旧 pending，避免错误复用
- **选中第一个后保留 RESOLVED 候选上下文**，同一会话可以继续 `那第二个呢`、`那第三个呢`，同时每次读取前重新校验；取消/新话题/过期后关闭

## 2. 支持的交互

候选顺序固定为：**相对路径长度升序，长度相同按字典序**，不按 mtime、扫描时间或索引时间排序。用户看到的“第一个”与实际读取的候选始终一致。

| 输入 | 行为 |
|---|---|
| `第一个` / `第1个` / `1` / `第一个文件` | 选择候选 1 |
| `第二个` | 选择候选 2 |
| `那第二个呢` / `第二个呢` | 在上一轮已选第一个后继续选择候选 2 |
| `第六个` | 选择候选 6 |
| `第七个`（超出范围） | 提示候选只有 N 个，保留 pending |
| `不是这个，第二个` | 更新为候选 2 |
| `dir6/t.md` | 按路径后缀消歧 |
| `取消` / `算了` | CANCELLED |
| `换一个文件` | 结束消歧，重新描述目标 |
| 无关新问题 | 取消 pending，进入正常路由 |

## 3. 读取前重新校验

选中候选后不会直接按旧序号读取，而是重新执行 `resolveCandidates(candidate.path, { allowScopeExtension:false })`：

- 文件仍存在且在 Scope 内 → 继续 DirectRead
- 文件已删除 → 不读取旧文件；重新发现或返回不可用
- Scope 已变化 → 不自动扩展；返回 `OUT_OF_SCOPE` 或重新消歧
- 候选集合变化 → 生成新的 pending，要求重新选择

## 4. Trace

`loop_events` 现在记录：

```text
route: conversational_reference
pending_id, reply, index/path, candidate_count

route: conversational_reference_resolution
pending_id, reference, resolved_candidate, target, scope_revalidation

route: tool
tool: DirectRead
target, result, scope
```

真实选择第二项 trace 包含：

```text
conversational_reference
conversational_reference_resolution
intent-router
file-content
direct-read
file-content-direct-read
query-short-circuit
citation-verification
verification:verified
```

## 5. Scope 展示一致性修复

上一轮回答显示 `*evidence*/` 但 evidence 文件实际允许，原因是展示字段仍保留旧默认规则。

本轮：

- 默认排除只包含 `_setup_tmp`、`tmp`、`temp`；
- `defaultExcludeNames` 不再包含 `*evidence*`；
- 展示与实际 `exclusionFor()` 使用同一份 Scope；
- 回答中固定展示：

```text
文件系统发现：N；Scope 允许：M；Scope 排除：K
```

## 6. 验收

自动化：**204/204** 通过（ROUTER-004 阶段；含 ROUTER-005/006 当前为 **209/209**），`npm run arch:lint` 通过。

新增 `tests/router-004.test.mjs`：

| 测试 | 结果 |
|---|---|
| 6 候选 → 第一个 | DirectRead 候选 1 |
| 长路径更新但更深的 `t.md` vs 短路径旧文件 | 第一候选是短路径 `z/t.md`，不按 mtime |
| 6 候选 → 第二个 | DirectRead 候选 2 |
| 6 候选 → 第一个 → `那第二个呢` → `那第三个呢` | 连续读取候选 1/2/3，读取前重新校验 |
| 6 候选 → 第六个 | 候选 6 |
| 6 候选 → 第七个 | 提示超出范围，保留 pending |
| 6 候选 → 取消 | CANCELLED |
| 路径后缀 `dir6/t.md` | 选择候选 6 |
| 会话 A 歧义，会话 B `第一个` | B 不继承 A |
| 新无关问题后 `第一个` | 不复用旧候选 |
| 消歧期间文件删除 | 不按旧序号读取 |
| 消歧期间 Scope 改变 | 不继续读取旧候选 |

真实 DeepSeek（`acceptance/real-router004-*.json`）：

- `t.md写了什么` → `AMBIGUOUS`，6 候选（路径长度升序）
- `第一个` → 直接读取 `fixture/t.md`
- 长度排序夹具：`z/t.md` 虽更旧，仍在更深的 `a/deep/path/t.md` 之前；真实 DeepSeek `第一个` 读取 `z/t.md`
- `那第二个呢` → 直接读取 `fixture-accept/t.md`
- `那第三个呢` → 直接读取 `fixture-degradation/t.md`
- 再次歧义 → `取消` → `CANCELLED`
- 其他 session `第一个` → 不继承候选

## 7. 已知限制

- Pending 只存在内存；服务重启或 10 分钟 TTL 到期后失效。
- UI 目前需要用户输入序号/路径，还没有“点击候选”的交互。
- API 客户端必须传 `sessionId`；不传时无法保证跨请求会话隔离。
- 暂不持久化 pending，不写 Schema。
- 文件扫描权限不足仍只有注入式测试，没有真实 Windows ACL 故障证据。

## 8. 判定

**R1.1-ROUTER-004：通过（当前验收范围内）。**

文件发现、Scope 过滤、目标解析、会话消歧和 DirectRead 现在形成可追踪链路；不会再让模型从零猜“第一个”指什么。
