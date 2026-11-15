# R1.1-ROUTER-003：Scope 过滤与文件存在性语义修复

> 日期：2026-11-15  
> 状态：已实施，自动化与真实 DeepSeek 验收通过  
> 范围：仅 FileDiscovery / Target Resolver / Scope 状态语义；未重写 RAG，未改 Schema，未新增 Agent  
> 前置：`docs/R1_1_ROUTER_AUDIT.md`、`docs/R1_1_ROUTER_FIX_REPORT.md`  
> 证据：`D:\AI workspace\R1_EVIDENCE_20261115\ROUTER-002\acceptance\`

## 0. 问题

ROUTER-002 后出现：

```text
t.md写了什么
→ target invalid
→ 文件不存在：t.md
→ Scope 排除了 _setup_tmp / evidence 等目录
```

文件系统里明明存在多个 `t.md`，但 Scope 过滤后候选为 0，系统直接返回 `NOT_FOUND`。这混淆了：

- 文件系统是否存在；
- 文件是否在授权 Scope 内；
- 当前 Scope 是否完整扫描；
- 目标是否唯一。

本轮修正这条语义链。

## 1. 物理发现与 Scope 过滤分离

`FileDiscoveryService` 现在：

- `scan(root)`：**只做物理扫描**，不再应用 Scope 排除；仍跳过 `.git`、`node_modules`、`.startnight` 等结构性目录。
- 每个文件分别计算：
  - `inScope`
  - `excluded`
  - `excludeReason`
- `snapshot()` 同时保留：
  - `files`：文件系统发现
  - `inScope`：Scope 允许
  - `excluded`：Scope 排除
  - `scanComplete` / `scanErrors`
- `inventoryStats()` 返回三数字：

```json
{
  "filesystem": 7,
  "inScope": 6,
  "excluded": 1,
  "scanComplete": true
}
```

文件枚举回答固定包含：

```text
文件系统发现：7；Scope 允许：6；Scope 排除：1。
```

## 2. 状态机

`resolveCandidates()` 返回以下状态：

| 状态 | 条件 |
|---|---|
| `found` | 唯一可访问候选；或用户显式给出完整路径 |
| `ambiguous` | 多个可访问同名文件 |
| `out_of_scope` | 物理候选 > 0，Scope 允许 = 0，且存在被排除候选 |
| `not_found` | 完整扫描后物理候选确实为 0 |
| `scan_incomplete` | 扫描出错，不能确认是否存在 |
| `access_denied` | 显式路径超出授权 Workspace 根 |
| `UNSUPPORTED_FORMAT` | 已定位文件但当前读取器不支持该格式（读取阶段） |

关键规则：

- `filesystemCandidates > 0 && inScopeCandidates = 0` → **OUT_OF_SCOPE**，不是 NOT_FOUND。
- `scanComplete = false` 且无候选 → **SCAN_INCOMPLETE**，不得返回 NOT_FOUND。
- 多个可访问同名文件 → **AMBIGUOUS**，不读取任何文件。
- 被排除候选会在回答中列出路径与排除原因。

## 3. 默认 Scope 调整

之前的默认排除包含 `test/tests/fixtures/fixture/*evidence*`，过度依赖目录名。现在：

- **默认只排除临时目录**：`_setup_tmp`、`tmp`、`temp`。
- `test/tests/fixtures/evidence` **不再默认禁止**；它们是普通目录，是否排除由用户 Scope 配置决定。
- 构建/缓存目录仍由结构性忽略规则处理（`node_modules`、`dist`、`build`、`coverage` 等）。
- 用户配置：

```json
// <project>/.startnight/scope.json
{
  "exclude": ["R1_EVIDENCE_20261115", "some/large/dir"],
  "excludeNames": ["my-temp"],
  "includeDefaultExcludes": false
}
```

- 环境变量：`STARTNIGHT_SCOPE_EXCLUDES=path1;path2`。
- 响应与回答展示实际 Scope 和排除原因。

## 4. 显式完整路径

用户明确给出完整相对路径时：

- 若路径在 Workspace 根内，即使被 Scope 排除，也允许**受控扩展读取**；
- 回答/证据标记 `scopeExtended=true`；
- 仍严格禁止路径越界；越界返回 `ACCESS_DENIED`；
- 这不改变默认 Scope，只对本次显式路径生效。

## 5. 目标绑定与三态

- `targetBinding` 新增状态：
  - `valid`
  - `ambiguous`
  - `out_of_scope`
  - `invalid`
  - `unknown`
- `OUT_OF_SCOPE` / `SCAN_INCOMPLETE` 不会显示为 `NOT_FOUND`，也不会 `verified`。
- 确定性回答按工具结果计算 claim：
  - 文件系统清单、文件存在性、Scope 排除事实 → `CONFIRMED`
  - 服务端实际模型不可得 → `UNKNOWN`

## 6. 真实验收

### 当前 Workspace

| 场景 | 结果 |
|---|---|
| `t.md写了什么` | 文件系统 7 / Scope 允许 6 / 排除 1；`AMBIGUOUS`，列出 6 个可访问候选和 1 个被排除候选，不读取 |
| `t.md是否存在` | 同上，`AMBIGUOUS`，不返回“文件不存在” |
| `startnight/README.md写了什么` | `FOUND`，直接读取，targetBinding=valid |
| `doc有哪些` | 三数字统计 + Scope 列表；不再按目录名静默排除 evidence/test |
| `_setup_tmp/t.md写了什么` | 显式路径 → 受控 Scope 扩展读取，`scopeExtended=true` |

### Out-of-Scope 夹具

| 场景 | 结果 |
|---|---|
| `only.md写了什么` | `OUT_OF_SCOPE`；文件系统 1 / Scope 0 / 排除 1；列出 `_setup_tmp/only.md` 与原因 |
| `_setup_tmp/only.md写了什么` | 显式路径 → `FOUND`，直接读取，targetBinding=valid |

### 真实 DeepSeek

日志：

- `real-deepseek-t-md-workspace.json`：`ambiguous`，6 个候选，无证据。
- `real-deepseek-t-md-exists.json`：`ambiguous`，不误报不存在。
- `real-deepseek-t-md-explicit.json`：精确路径直接读取，targetBinding=valid。
- `real-deepseek-out-of-scope-diagnostic.json`：`OUT_OF_SCOPE`，三数字 1/0/1。
- `real-deepseek-out-of-scope-explicit.json`：显式路径读取成功，`scopeExtended=true`。
- `real-deepseek-identity.json`：运行时元数据 confirmed，server model UNKNOWN。

### 扫描不完整

Windows 下无法稳定用 ACL 制造权限拒绝；使用注入 scanner 的自动化测试：

- `scanner` 返回 `scanComplete=false`；
- `resolveCandidates('missing.md')` → `scan_incomplete`；
- `snapshot().scanComplete=false`。

这不是真实权限故障的替代 PASS；真实权限故障仍需在隔离机器上验证。

## 7. 回归

- `npm test`：**200/200**（ROUTER-003 阶段；含 ROUTER-004/排序修复当前为 **204/204**）
- `npm run arch:lint`：通过
- 新增/更新：
  - `tests/router-002.test.mjs`：OUT_OF_SCOPE、控制式 Scope 扩展、歧义
  - `tests/file-discovery.test.mjs`：物理扫描/Scope 分离、scan incomplete
  - `tests/file-intent-api.test.mjs`：枚举三数字、直接读取
  - `tests/evidence-verification.test.mjs`：targetBinding

## 8. 已知限制

- `SCAN_INCOMPLETE` 仅有注入式测试，未在真实 Windows 权限拒绝目录上验证。
- 显式路径的 Scope 扩展是“用户明确路径”自动生效，没有额外确认 UI；后续可增加确认卡。
- 默认不再排除 test/fixtures/evidence；用户需要在 Scope 配置中显式排除测试产物。
- `.doc/.docx` 仍只支持发现与 `UNSUPPORTED_FORMAT`，没有解析。
- `answerSupport` 仍是确定性启发式。

## 9. 验收判定

文件系统发现、Scope 允许、Scope 排除三个数字在回答中一致出现；`OUT_OF_SCOPE != NOT_FOUND`；`AMBIGUOUS` 不读取；`SCAN_INCOMPLETE` 不谎称不存在。

**R1.1-ROUTER-003：通过（在真实 DeepSeek + 真实文件系统范围内；权限故障场景仅注入测试，见限制）。**
