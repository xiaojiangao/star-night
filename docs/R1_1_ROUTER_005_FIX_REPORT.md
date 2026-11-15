# R1.1-ROUTER-005：文件打开动作与文件筛选

> 日期：2026-11-15  
> 状态：最小闭环已实施，自动化 + 真实 DeepSeek 验收通过  
> 范围：Intent Router / FileDiscovery / Runtime 的文件动作与筛选；不改 RAG，不改 Schema，不新增 Agent  
> 证据：`D:\AI workspace\R1_EVIDENCE_20261115\ROUTER-002\acceptance\`

## 0. 问题

上一轮测试暴露：

- `打开t.md` 被解析成文件名 `打开t.md`，动作没有生效。
- 如果确实存在名为 `打开t.md` 的文件，不能简单剥掉“打开”前缀，否则会打开错误文件。
- `哪个doc是设计文档` 仍进入 RAG，不能完成文件筛选。

## 1. 文件打开意图

新增 `file-open`：

```text
打开t.md
查看 docs/a.md
预览 t.md
定位 docs/a.md
请打开 docs/a.md
```

解析产生两个候选解释：

```json
{
  "exactTarget": "打开t.md",  // 字面文件名（无空格时）
  "actionTarget": "t.md",     // 去除动作词后的目标
  "fileName": "t.md"
}
```

Runtime 用 FileDiscovery 同时验证两个解释：

| 情况 | 行为 |
|---|---|
| 只有 `t.md` 存在 | 打开 `t.md` |
| 只有 `打开t.md` 存在 | 打开字面文件 `打开t.md` |
| 两者都存在 | **动作目标优先**：`打开t.md` 按 `t.md` 解析；多个 `t.md` 时返回这些候选，不把字面 `打开t.md` 当默认目标 |
| 明确打开字面文件 | `打开 打开t.md` 或完整相对路径；只在动作目标无法解析时自动使用字面文件 |
| `打开 docs/a.md` | 只按动作目标 `docs/a.md` |
| 不存在 | `NOT_FOUND` |
| DOC/DOCX | `UNSUPPORTED_FORMAT`，不伪造打开 |
| 被 Scope 排除 | `OUT_OF_SCOPE` |

有空格时 `exactTarget` 为 null，避免把“打开 docs/a.md”整句当作文件名。

动作成功返回：

```json
"action": { "type": "open-file", "path": "t.md", "format": "Markdown" }
```

UI 收到 `open-file` 后自动打开预览；API 调用方也可自行处理。

## 2. 文件筛选意图

新增 `file-search`，识别：

```text
哪个md是设计文档
哪些md是架构文档
哪个doc是设计文档
哪个文件是设计文档
```

流程：

```text
FileDiscovery 枚举候选
  → 按扩展名过滤
  → 文件名匹配
  → 支持读取的格式读取当前内容并匹配
  → 返回匹配文件 + 匹配依据
```

不满足条件的候选不会被 RAG 替代。

回答固定包含：

```text
范围：...
文件系统发现：N；Scope 允许：M；Scope 排除：K
找到 X 个与“设计”匹配的文件：
- docs/design.md（Markdown；内容匹配）
```

DOC/DOCX 无法解析内容时，列出候选并明确“不支持内容解析”，状态为 `partial`，不谎称未找到。

## 3. 候选顺序

文件筛选与 Pending 候选继续按：

```text
相对路径长度升序
长度相同 → 字典序
```

不使用 mtime/扫描时间。实际 Workspace 候选长度已验证为 42/49/49/53/54/58/58/63。

## 4. 真实验收

真实 DeepSeek / 真实文件夹具：

`fixture-open-both`：

- 实际 Workspace 有多个 `t.md` 和字面 `打开t.md`
- `打开t.md` → `AMBIGUOUS`，候选是 9 个 `t.md`，**不包含**字面 `打开t.md`
- `打开第一个` → 打开 `fixture/t.md`
- `打开 打开t.md` → 进入字面文件候选，需再消歧（两个 `打开t.md`）
- `打开 docs/design.md` → 打开成功
- `打开 test.docx` → `UNSUPPORTED_FORMAT` / partial
- `哪个md是设计文档` → `docs/design.md`，内容匹配

`fixture-open-literal`：

- 仅有 `打开t.md`
- `打开t.md` → 直接打开字面文件 `打开t.md`

日志：

- `real-router005-open-ambiguous.json`
- `real-router005-open-literal-pick.json`
- `real-router005-open-priority-ambiguous.json`
- `real-router005-open-priority-first.json`
- `real-router005-open-literal-named.json`
- `real-router005-open-path.json`
- `real-router005-open-unsupported.json`
- `real-router005-open-literal-only.json`
- `real-router005-search-design.json`

## 5. 回归

- `npm test`：**208/208**（ROUTER-005 阶段；含 ROUTER-006 当前为 **209/209**）
- `npm run arch:lint`：通过
- 新增 `tests/router-005.test.mjs`：
  - 打开动作，不误吞中文前缀
  - 字面文件名 `打开t.md`
  - 字面文件 + 动作目标同时存在 → 动作目标优先，不抢占 `t.md`
  - 文件筛选：md 内容匹配
  - doc 不支持解析 → partial
  - 不存在 → not_found

## 6. 已知限制

- 文件筛选目前是确定性的文件名/内容关键词匹配，不是语义分类；复杂同义表达可能返回 partial/not_found。
- 仅可读取 Markdown/Text/JSON/PDF 文本内容；DOC/DOCX 仍不支持解析。
- `打开` 动作依赖 UI 处理 `action` 字段；API 调用方需自行打开预览。
- 动作目标优先；字面同名文件需 `打开 打开t.md` 或完整路径明确指向，避免抢占 `t.md`。
- 路径长度排序规则仍为当前产品约定；如需改为内容长度/大小需要另行定义。
