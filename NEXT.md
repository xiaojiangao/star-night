# NEXT — 交接备忘（2026-11-13 下班前）

> 这是给“换一台机器继续干”的交接说明，不是产品文档。看完即可删。

## 当前状态

- 交付物是**设计文档 + 交互原型**，代码尚未开工。
- **v1.4 已合并 gpt1.4 / gemini1.4 评审并冻结**：不新增功能、不另开 v1.5、代码库不为 M6 建空表或空接口。
- 实现基线是 **v1.3**（`docs/KERNEL_ARCHITECTURE_V1.3.md`），v1.4 只做 M6 预留。
- 测试：`npm test` → 21/21 通过（文档 16 + 原型 5）。

## 下一步（唯一优先项）

回到 **M0-A 最小运行时**垂直切片：

```text
打开文件 → 提问 → 带引用回答 → 验证 → Trace 落库
```

M0-A 范围（见 PRD 里程碑）：五个内核 + ToolGateway / ContextManager / ModelRouter 契约、ToolGateway 最小权限、单 Agent、Query Run、真实文件问答。

## 目录

| 路径 | 内容 |
|---|---|
| `docs/PRD.md` | 产品需求、里程碑、风险 |
| `docs/KERNEL_ARCHITECTURE_V1.3.md` | **实现基线** |
| `docs/KERNEL_ARCHITECTURE_V1.4.md` | M6 预留，已冻结 |
| `docs/TECH_DESIGN.md` | 技术设计 + 预留 schema |
| `docs/ACCEPTANCE_TESTS.md` | 验收用例，⚪ = 预留，🟡 = 待实现 |
| `docs/DESIGN_VS_MARKET.md` | 竞品对比 |
| `prototype/` | 可点击交互原型（纯 HTML/JS） |
| `tests/` | Node test runner；原型测试用本机 Edge/Chrome CDP |
| `gpt*.md` / `gemini*.md` | 历次外部评审原文（决策依据） |

## 回家后怎么跑

```bash
node -v          # 需要 Node 22+
npm test         # 不需要 npm install，没有依赖
```

原型直接双击 `prototype/index.html`，或跑 `npm run test:prototype`。

- 浏览器不在默认路径时，用 `EDGE_PATH` 指定。
- 测试全部使用相对路径，换盘符 / 换用户名不受影响。
- 本机 `.claude/settings.local.json` 是环境权限，不属于项目内容。

## 尚未完成 / 有意不做

- M0-A 代码：未开始。
- 多人协作、通讯中枢：仅文档预留，验收状态 ⚪，不排期。
- 后端能力（记忆、并发、多 Agent、自进化、安全）：只有契约与验收用例，未实现。
