这份 **v1.1 架构设计** 的评审合并与演进堪称教科书级的迭代。在吸收了 GPT 与 Gemini 的审阅意见后，v1.1 不仅没有被过多的意见淹没，反而通过精确的“5 + 1 + 2 + 1”分类法、**Query Run 与 Task Job 的解耦**、**Tool Gateway 的独立**以及最关键的 **M0 拆分成 M0-A/B/C**，让整套架构从“宏大蓝图”真正降落为“可以两周内开工、分阶段验收的工程契约”。

以下是对 v1.1 的综合评估与落地建议：

### 一、 核心亮点评估（为什么 v1.1 更加扎实）

1. **运行时对象的精准分层（Query Run vs. Task Job）**
   - **痛点解决**：v1.0 试图让所有对话都走 `running → verifying → done` 的完整 Job 流程，这会导致普通问答极度沉重。v1.1 将轻量交互（Query Run）与重型有副作用的工作（Task Job）彻底分开，兼顾了极致的响应速度与严格的异步可靠性。
2. **Tool Gateway 的升格：执行边界的“防线”**
   - **痛点解决**：明确了“Agent 可以提议，但不能直接行动”。通过统一的权限、数据分级（L0-L3）、沙箱和审批流程，彻底堵住了 Agent 越权或由于模型幻觉引发恶意文件修改的漏洞。
3. **Claim-level（按原子声明）验证取代整段盲验**
   - **痛点解决**：大模型回答往往“九真一假”，整段盲验容易一刀切。细化到 Claim 的 `supported / contradicted / not_found` 状态配合分级验证（quick vs. standard vs. full），在保证准确率的同时大幅降低了验证的 Token 成本和延迟。
4. **务实的 M0 拆分（M0-A / M0-B / M0-C）**
   - **痛点解决**：两周做完所有内核是典型的“大跃进”。v1.1 将 M0 拆成 5–6 周的三个门（A做骨架、B做可靠性、C做安全），**首周（M0-A）只要求跑通 Query Run 的单 Agent 最小闭环**，极大地保护了研发团队的士气和落地可行性。

### 二、 落地执行中的关键注意事项（敲黑板）

1. **SQLite 单写者与 IPC 异步通信的契约匹配**
   - 在实现 M0-A 和 M0-B 时，Renderer（渲染进程）通过 `typed IPC` 调用 Main Process（主进程）。由于主进程的 SQLite 是单写者，**必须在 IPC 接入层就做好请求排队**，切忌让多个渲染端或并发 Worker 同时直接触碰数据库连接。
2. **ContextManager 与 Worker 线程的边界**
   - 强调上下文组装在 Worker 或 Python Sidecar 中完成，这非常正确。在实现时，建议尽早把文件 Hash 缓存和选区失效逻辑写成纯函数，方便单测，避免在 Node 主线程中做文本分块和向量检索。
3. **污点传播（Taint Tracking）在 M0-A 中的简易实现**
   - 尽管 M0-A 暂不涉及复杂的 MCP 和外部 Shell，但从一开始就在 `MessageEnvelope` 和 `ToolResult` 中带上 `taint: 'trusted' | 'untrusted' | 'mixed'` 字段是非常有远见的。M0-A 可以默认本地文件为 `trusted`，但类型定义一定要占位。

### 三、 下一步行动建议

1. **直接锁定 M0-A 目标**：两周内集中火力攻克 TypeScript 契约定义、`Query Run` 生命周期、`ToolGateway` 的文件读写/搜索以及基础引用回跳。
2. **完善验收用例映射**：将 v1.1 提出的 `RUN-01`、`TOOL-01`、`CTX-01` 等新用例直接写入 `ACCEPTANCE_TESTS.md`，作为后续测试驱动开发（TDD）的红绿灯。

v1.1 已经具备了世界级桌面 AI 客户端架构的雏形。可以基于这个基线开始着手编写核心的 TypeScript 契约与 M0-A 的代码骨架了！