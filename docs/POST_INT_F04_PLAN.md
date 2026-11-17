# INT-F04 完成后的下一阶段计划

> 日期：2026-11-17
> 状态：**INT-F04 核心阶段完成；下一阶段未授权**
> 冻结基线：INT-F04 设计 v2.1、INT-F04.1/.2/.3 PASS
> 不启动：C4、Office/PDF/图片、多文件 Agent、真实 Provider 实现

## 1. 当前工程状态

```text
StartNight Agent 单文件编辑闭环
  Proposal Review
  → 独立 Apply
  → Verify
  → 独立 Save
  → Version / Receipt
  → 生产 UI 可操作
```

测试基线：

```text
npm test          622/622
test:int-f04-3     4/4
test:int-f04-2     4/4
test:docs         21/21
arch:lint         PASS
build:renderer    PASS
```

## 2. 推荐下一步：真实 Provider + 发布安全门禁

### 2.1 真实 Provider 集成门禁

目标：证明真实模型能可靠理解编辑需求、正确调用工具、遵守审批边界、失败时安全停止。

建议验证：

- Mock / Ollama / DeepSeek / Anthropic / OpenAI 路由可切换；
- 真实模型能完成 open → propose → apply → verify → save；
- 模型不能自行批准 Apply/Save；
- 工具调用参数错误、未知工具、超时、预算耗尽时安全停止；
- 失败不重复执行、不产生第二 Version/Receipt；
- Token 不进入模型上下文、日志、前端存储。

### 2.2 发布安全门禁

- Approval Token 日志/错误/遥测检查；
- 凭据存储与脱敏；
- 权限与文件系统边界；
- 更新/安装/签名；
- 崩溃恢复与审计导出；
- 发布说明不得超出已验证能力。

## 3. 后续但独立

| 方向 | 处理 |
|---|---|
| Office / PDF / 图片编辑 | 独立能力范围评审 |
| 多文件 Agent 编辑 | 独立设计与安全门禁 |
| C4 多文件/组审批 | 独立范围评审，不默认紧随 INT-F04 |
| 用户级 Wait/Run 取消 UI | 独立交互评审 |

## 4. 不扩大当前阶段

- 不修改 INT-F04.1/.2/.3 冻结契约。
- 不修改 B1～B4.4、C3.1。
- 不把 Mock Provider 证据解释为真实模型已验证。
- 不在未评审前启动 C4。

## 5. 下一步决策点

1. 先做真实 Provider 集成门禁，还是先做发布安全门禁。
2. 真实 Provider 验证是否限定单文件编辑闭环。
3. 真实失败样本与发布门禁的验收矩阵。

## 6. 一句话

**INT-F04 证明 Agent 编辑闭环在 Mock Provider 下可工作；下一步要证明真实模型和发布安全边界同样可靠，而不是继续增加编辑功能。**

## 7. 已提交的下一阶段评审材料

- 真实 Provider 门禁设计 v1.2-final：`docs/REAL_PROVIDER_GATE_DESIGN_v1.md`
- 真实 Provider 测试矩阵与 fixture 规范：`docs/REAL_PROVIDER_GATE_TEST_MATRIX.md`
- 未验证风险登记：`docs/REAL_PROVIDER_GATE_RISK_REGISTER.md`
- P1 评审结论与冻结边界：`docs/REAL_PROVIDER_GATE_FREEZE.md`
- 发布安全门禁范围草案：`docs/RELEASE_SECURITY_GATE_SCOPE.md`

两者独立评审、独立签字，不合并为同一阶段。
