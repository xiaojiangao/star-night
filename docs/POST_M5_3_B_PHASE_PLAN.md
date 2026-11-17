# M5.3-B 阶段收口与下一阶段切换计划

> 日期：2026-11-17
> 状态：**阶段收口；C4 未启动；INT-F04 独立登记**
> 冻结基线：`0d4b19e`（M5.3-B 整体冻结）
> 不修改：B1～B4.4 冻结契约、迁移 42～47、总验收口径

## 1. 阶段收口

- M5.3-B 按方案 A 冻结。
- 生产 UI 正式编辑路径：宿主直连 `EditService`。
- Agent 工具执行路径：库级验证通过，生产 UI 未接线。
- 602/602、文档 21/21、arch:lint PASS 为冻结测试基线。
- 冻结后不再为本阶段增加功能或修改契约。

## 2. INT-F04 独立登记

| 项 | 内容 |
|---|---|
| ID | INT-F04 |
| 名称 | Agent 工具链生产接线 |
| 状态 | Backlog，未启动 |
| 前置 | M5.3-B 冻结完成 |
| 目标 | 让生产 UI 的一条真实编辑路径经过 B2/B3 Agent 工具链 |

必须验证：

1. 生产组合根使用与 UI 一致的数据库、Approval、ExecutionControl、SessionLifecycle 实例。
2. `AgentRuntime` 真实创建 Wait、Resume、Claim。
3. B3 Handler 与 ResultVerifier 进入生产执行路径。
4. UI 审批与 Agent 工具审批不双绑、不重复消费、不错误授权。
5. Kill、Boot Recovery、SessionLifecycle 在 Agent 执行路径仍然有效。
6. 真实 HTTP 路由测试证明没有绕过 B2/B3。

不在本项内：

- 修改 B1～B4.4 冻结契约。
- C4 多文件/组审批。
- UI Kill 面板。
- 真实 Provider 与发布级 Token 审计。

## 3. C4 范围门禁

C4 **不默认紧接 M5.3-B 启动**。启动前必须单独提交并评审：

- C4 范围与产品价值；
- 与 C3.1、C4 多文件/组审批的依赖；
- 是否依赖 INT-F04 或可独立；
- 迁移版本、验收矩阵、回滚方案；
- 与 Kill/Boot/Session 状态机的交互。

未通过 C4 设计门禁前不写 C4 代码。

## 4. 同步策略

当前：

```text
branch: m0a-runtime
HEAD:   本文件提交（阶段切换计划）
freeze: 0d4b19e（M5.3-B 整体冻结）
origin: origin/m0a-runtime
ahead:  13 commits
main:   origin/main（旧基线，未合并）
```

建议同步顺序（待用户授权执行）：

1. 在 `0d4b19e` 创建 annotated tag `m5.3-b-frozen`。
2. 推送 `m0a-runtime` 与 tag。
3. 暂不合并 `main`，等下一阶段分支/发布策略确认。
4. 若远端认证不可用，先 `git bundle create` 备份，不写凭据到仓库。

## 5. 下一决策点

- 是否推送冻结基线到远端。
- 先启动 INT-F04，还是先做 C4 范围评审。
- 两者都不在当前冻结范围内自动启动。

## 6. 一句话

**M5.3-B 已收口；接下来的工作必须重新取得范围授权，不能从冻结提交顺延。**
