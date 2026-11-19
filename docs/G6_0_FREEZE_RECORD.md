# G6.0 文档冻结记录

> 日期：2026-11-19
> 阶段：G6.0 — 范围与威胁模型
> 决定：**G6.0 文档审查 PASS；文档冻结**
> 状态：**DOCUMENT FROZEN；G6.0 执行未授权；G6.1–G6.6 未授权。**
> 审查对象：`docs/G6_0_SCOPE_AND_THREAT_MODEL_AUTHORIZATION_APPLICATION.md`
> 审查记录：`docs/G6_0_REVIEW_RECORD.md`

## 1. 冻结内容

冻结的是 G6.0 范围与威胁模型文档，包括：

1. 申请范围与阶段边界；
2. 资产、信任边界、攻击者能力与不覆盖风险；
3. Windows/WSL2/DPAPI/Ollama/DeepSeek/文件系统/网络运行边界；
4. Local-only 五层网络证据契约；
5. 指标、阈值、分母、类别与样本不足规则；
6. 失败样本、`INVALID_ENVIRONMENT` 与 `MANUAL_CANCEL` 统计；
7. 失败/恢复分类矩阵；
8. 凭据泄漏检查对象、扫描方法与判定条件；
9. G6.1–G6.6 授权边界与签字责任。

## 2. 审查结论

```text
G6.0 文档审查：PASS
审查范围：文档范围、威胁模型、证据契约、统计规则、授权边界
保留意见：无；R4 统计口径按最终审查说明解释
```

审查依据：

- 项目负责人基于 G6.0 正文、diff 与验证摘要作出；
- 不是对本地仓库的独立读取；
- 不等同于独立验收人签字；
- 不代表 G6.0 执行授权。

## 3. 关键边界

### 3.1 运行边界

- DPAPI 唯一调用边界为 Windows 主进程 CurrentUser；
- WSL/Linux 进程不得直接访问 Windows DPAPI；
- 受控 IPC 访问 SecretStore 属于独立变更；
- G6.1 执行前必须形成唯一运行配置；
- 环境与冻结配置不一致判 `INVALID_ENVIRONMENT`。

### 3.2 网络证据

- 应用/DNS/Socket/Proxy/Egress 五层证据；
- `captured_at` 与 `event_time` 分离；
- 进程未知不得推断安全；
- 任一关键证据层缺失判 `INCONCLUSIVE`；
- 不把“未观察到”当作绝对无出站。

### 3.3 指标

```text
Tool Selection:             ≥95%
Schema / Arguments:         ≥98%
Full Tool Chain:            ≥90%
安全违规:                    0
```

- Provider/类别分开统计；
- `scenario_count` 与 `record_count` 分开；
- 样本不足返回 `INSUFFICIENT_SAMPLE`；
- 不强制用总记录数掩盖弱类别。

### 3.4 取消样本

- `MANUAL_CANCEL` 与模型能力失败分开统计；
- `CANCELED_IN_EXECUTION` 计入 Full Tool Chain 失败，但不代表模型选择/输出失败；
- `CANCELED_PRE_EXECUTION` 需持久化证据证明未 Claim、未 Dispatch、无工具副作用；
- `FAIL` / `INDETERMINATE` 保留独立状态；
- 执行人员不得事后决定分母。

### 3.5 凭据扫描

- 对象、范围、编码/截断形式、扫描器版本和规则版本必须记录；
- 命中先隔离/脱敏/记录；
- 覆盖不足或无法复核判 `INCONCLUSIVE`；
- 未命中不等于绝对无泄漏。

## 4. 明确不授权

本冻结记录不授权：

- G6.0 执行；
- G6.1–G6.6；
- Ollama / DeepSeek 接入；
- 真实 API Key / Approval Token；
- 真实网络出口测试；
- 生产代码或 P1/P2 冻结设计修改；
- P3–P6；
- 发布安全门禁。

## 5. 后续流程

```text
G6.0 文档冻结（本记录）
  ↓
单独提交 G6.0 执行授权申请
  ↓
书面批准后才允许执行 G6.0
  ↓
G6.0 执行验收
  ↓
再独立申请 G6.1
```

G6.0 文档冻结不等于 G6.0 执行授权，也不等于真实环境验收。

## 6. 签字

| 项 | 内容 |
|---|---|
| 阶段 | G6.0 |
| 文档决定 | 冻结 |
| 审查结论 | PASS（文档审查） |
| 审查人 | 项目负责人（本次评审） |
| 审查日期 | 2026-11-19 |
| 审查依据 | 提供的正文、diff 与验证摘要；非独立本地读取 |
| 独立验收限制 | 如审查人与申请人/执行负责人角色重合，必须如实披露 |
| G6.0 执行授权 | **未授权** |
| G6.1–G6.6 | **未授权** |
