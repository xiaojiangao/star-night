# R1.1-ROUTER-006：会话最近打开与未完成状态

> 日期：2026-11-15  
> 状态：最小闭环已实施，自动化 + 真实 DeepSeek 验收通过  
> 范围：Runtime 会话短期状态；不改 RAG，不改 Schema，不新增 Agent  
> 前置：`docs/R1_1_ROUTER_004_FIX_REPORT.md`、`docs/R1_1_ROUTER_005_FIX_REPORT.md`  
> 证据：`D:\AI workspace\R1_EVIDENCE_20261115\ROUTER-002\acceptance\`

## 0. 问题

- `我上次打开是哪个` 被送进 RAG，返回“未找到”。
- `打开我上次未完成的` 同样无法回答，因为没有记录最近打开的文件/任务。
- 用户已经明确操作过文件，Runtime 却没有保存短期交互状态。

## 1. 会话最近打开

在 `PendingDisambiguationStore` 中增加同 session 的打开记录：

```text
projectId + sessionId → {
  last: { path, format, at, via },
  recent: [最近 10 条]
}
```

记录来源：

- Runtime `file-open` 成功后自动记录（via=`file-open`）
- UI 文件树/引用预打开时调用 `POST /api/session/open`（via=`ui`）

支持：

```text
我上次打开是哪个
上次打开的是哪个文件
最近打开的是什么
```

回答：

```text
你上次打开的是：startnight/README.md
```

不同 session 不共享记录。

## 2. “上次未完成”

当前没有把“文件打开”与“任务完成”混为一谈。

```text
打开我上次未完成的
→ partial
→ 当前会话没有“未完成”状态记录；最近打开的是：startnight/README.md。
→ 请说明要打开的文件或未完成任务。
```

不猜测，不把“最近打开”自动当成“未完成”。后续如果需要完整的未完成任务恢复，应接入 Run/Job 状态，而不是复用打开记录。

## 3. 真实 DeepSeek 验收

- `打开 startnight/README.md` → `file-open` verified，记录打开
- `我上次打开是哪个` → `session-recall` verified，返回 `startnight/README.md`
- `打开我上次未完成的` → `session-recall` partial，明确未建模，不猜测
- 其他 session → `当前会话还没有打开记录`

日志：

- `real-router006-open-readme.json`
- `real-router006-last-open.json`
- `real-router006-unfinished.json`
- `real-router006-other-session.json`

## 4. Trace

`loop_events`：

```text
route → tool
tool: SessionContext
field: last-open / unfinished
result: path / null
```

## 5. 回归

- `npm test`：**209/209**
- `npm run arch:lint`：通过
- 新增 `tests/router-006.test.mjs`：
  - 无记录 → not_found
  - 打开后回忆 → verified
  - 其他 session 不可见
  - “未完成” → partial，不猜测
  - UI `/api/session/open` 记录后可回忆

## 6. 已知限制

- 打开记录只存在内存，重启/10 分钟 TTL 后会失效。
- 只记录当前 session；跨天/跨应用重启的“最近打开”尚未持久化。
- “未完成”目前没有与 Run/Job 状态打通，不自动恢复任务。
- 文件打开记录是路径字符串，重命名后不会自动跟随。
