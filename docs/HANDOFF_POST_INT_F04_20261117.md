# StartNight 交接文档 — INT-F04 冻结后

> 日期：2026-11-17
> 分支：`m0a-runtime`
> 远端：`http://38.55.194.91:7300/xiaojiangao/startnight.git`（VPS Gitea）
> 交接目的：换机器继续，不重新推导已冻结结论，不提前进入真实 Provider 实现
> 当前基线：`b4af670`（INT-F04 冻结）、tag `int-f04-frozen`

## 1. 一分钟结论

StartNight 已完成 **INT-F04 核心阶段**：

- 生产 HTTP Agent 工具链：Apply / Verify / Save。
- 真实浏览器 UI：Agent 编辑入口。
- Proposal Review、独立 Apply、独立 Save。
- Wait / Approval / Resume / Claim。
- C3.1 文件事务、ResultVerifier、Version / Receipt。
- 刷新恢复、拒绝路径、SIGKILL 恢复、双路径隔离。
- INT-F04 测试基线：**622/622**。

当前处于：**P1 正式设计冻结已批准（设计基线 v1.2-final）；运行验证未通过；P2～P6 未授权。**

## 2. 冻结状态

| 项目 | 状态 |
|---|---|
| M5.3-B | PASS / 冻结 / tag `m5.3-b-frozen` |
| INT-F04 设计 v2.1 | PASS / 冻结 |
| INT-F04.1 Apply / Verify | PASS / 冻结 |
| INT-F04.2 Save | PASS / 冻结 |
| INT-F04.3 生产 UI | PASS / 冻结 |
| INT-F04 核心阶段 | 完成 / tag `int-f04-frozen` |
| 真实 Provider 门禁 v1.2-final | P1 正式设计冻结已批准（仅设计基线） |
| 发布安全门禁 | 范围草案，未设计 |
| C4 | 未启动 |

## 3. 环境

```text
Windows 11 Pro 10.0.26200
Node v22.19.0
npm 10.9.3
NTFS 本地卷
```

Node ≥ 22.5（`node:sqlite`）。

## 4. 验收命令

```bash
npm ci
npm test                      # 622/622
npm run test:int-f04-3        # 4/4
npm run test:int-f04-2        # 4/4
npm run test:int-f04-1        # 12/12
npm run test:docs             # 21/21
npm run arch:lint             # PASS
npm run build:renderer        # PASS
```

真实 Provider 的 PG/X 矩阵**尚未执行**；`test:docs`/`arch:lint` 只证明文档与边界检查。

## 5. 最近提交

```text
9a57418 docs：真实 Provider 门禁最终评审稿与 PG/X 验收矩阵
b309e41 docs：真实 Provider 门禁 v1.1 最终设计评审稿
ed1542e docs：真实 Provider 门禁 v1.1 落实 R1–R9
105cea7 docs：真实 Provider 门禁 v1 纳入范围决策
d9f7a5b docs：真实 Provider 与发布安全门禁评审材料
b4af670 docs：INT-F04.3 与 INT-F04 核心阶段正式冻结
f623175 test：补齐 INT-F04.3 刷新、拒绝与授权隔离证据
3490ad9 feat：INT-F04.3 生产 UI Agent 编辑入口与 INT-F04.2 冻结
54b3f02 test：补测 INT-F04.2 Save SIGKILL 与 Verify 前置证据
cb7dddd feat：INT-F04.2 Agent Save 工具链与 INT-F04.1 冻结
47fd996 test：补测 INT-F04.1 Session、断开、SIGKILL 与身份隔离
```

交接文档提交在 `9a57418` 之后。

## 6. 关键文件

| 文件 | 用途 |
|---|---|
| `docs/INT_F04_STAGE_FREEZE.md` | INT-F04 总冻结 |
| `docs/INT_F04_3_FREEZE.md` | 生产 UI 冻结 |
| `docs/INT_F04_2_FREEZE.md` | Save 冻结 |
| `docs/INT_F04_1_FREEZE.md` | Apply/Verify 冻结 |
| `docs/REAL_PROVIDER_GATE_DESIGN_v1.md` | 真实 Provider 门禁 v1.2-final P1 正式冻结评审稿 |
| `docs/REAL_PROVIDER_GATE_TEST_MATRIX.md` | PG-01～26 / X-01～08 与 50 个 fixture 规范 |
| `docs/REAL_PROVIDER_GATE_RISK_REGISTER.md` | 未验证风险、责任阶段、解除条件 |
| `docs/REAL_PROVIDER_GATE_FREEZE.md` | P1 评审结论与冻结边界（未批准） |
| `docs/RELEASE_SECURITY_GATE_SCOPE.md` | 发布安全门禁独立范围 |
| `docs/POST_INT_F04_PLAN.md` | 下一阶段计划 |
| `src/core/agent-tool-service.js` | 异步 Agent Run/Wait/Approve/Deny |
| `src/core/project-execution-services.js` | 项目级生产服务集 |
| `renderer/src/AgentEditPanel.tsx` | 生产 UI Agent 编辑入口 |

## 7. 已实现的关键边界

- Provider/Kernel 分离：Provider 只提出 ToolCall；Kernel 授权、执行、验证、恢复。
- Apply 与 Save 独立 Approval。
- Wait/Claim 与 generation 门控。
- ToolCall 幂等设计（真实 Provider 门禁，设计层）。
- UI 不接触 Approval Token。
- 刷新后从服务端恢复 Run/Wait，localStorage 只存 RunId/stage。
- Agent 与宿主直连编辑路径并存。
- 迁移 42～49 已冻结；不修改 C3.1/B1～B4.4。

## 8. 当前未完成

- 真实 Provider 门禁运行验证（PG-01～PG-26、X-01～X-08）。
- PG-01～PG-26、X-01～X-08 实际执行。
- Real Ollama / DeepSeek 测试环境与固定 fixture。
- Windows DPAPI / SecretStore 实现验证。
- 发布安全门禁设计（Token、日志、凭据、权限、更新、安装）。
- C4、Office/PDF/图片、多文件 Agent。
- 真实模型 UI 稳定性与成本验证。

## 9. 下一步

### 推荐顺序

1. P1 已冻结（设计基线 v1.2-final）。
2. P2：Provider 接口/能力声明（需单独评审授权）。
4. P3：50+ 场景、150+ 记录测试集。
5. P4：UI 降级/取消/恢复。
6. P5：发布门禁规则。
7. P6：单独申请实现授权。

P1 冻结不等于 Provider 实现授权。

### 不启动

- C4。
- Office/PDF/图片。
- 多文件 Agent。
- 发布安全门禁与 Provider 门禁合并。

## 10. 重要提醒

- 不要因为 Mock 测试通过就宣称真实模型可用。
- 不要把 UI 成功提示当作执行成功；以 ResultVerifier/Receipt/Version 为准。
- 不要重跑已 Claim/Handler 的写操作；按 B2/B4.4/C3.1 恢复。
- 不得把 Provider 重试当成工具执行重试。
- 不得静默切换 Provider，尤其 local-only 任务不得转云端。
- 不得提交或记录 Provider Token、Approval Token、API Key。
- 不修改 INT-F04、B1～B4.4、C3.1 已冻结契约。

## 11. 一句话

**StartNight 已经拥有可用的 Agent 单文件编辑闭环；下一阶段不是增加功能，而是证明真实模型和发布安全边界同样可靠。**
