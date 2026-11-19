# G6.0 执行授权申请

> 日期：2026-11-19
> 状态：**申请中；G6.0 执行未授权；G6.1–G6.6 未授权；不接真实 Provider、不使用真实凭据、不做真实网络测试。**
> 依据：`docs/G6_0_FREEZE_RECORD.md`（G6.0 文档 FROZEN）
> 范围：只申请执行 G6.0 **阶段治理动作**，不申请 G6.1，也不申请任何真实环境测试

## 1. 当前状态

| 项 | 状态 |
|---|---|
| G6.0 文档 | FROZEN（2026-11-19） |
| G6.0 执行授权 | **未授权** |
| G6.1–G6.6 | 未授权 |
| Ollama / DeepSeek | 未授权 |
| 真实凭据 / 网络 | 未授权 |
| 生产代码 / P3–P6 / 发布 | 未授权 |

G6.0 文档冻结不等于 G6.0 执行授权。

## 2. 申请目的

申请执行 G6.0 阶段的治理动作：

1. 将冻结的 G6.0 文档设为只读基线；
2. 指定申请人、阶段批准人、执行负责人、独立验收人；
3. 记录 G6.0 冻结文档哈希与基线；
4. 确认 G6.0 执行期间不接真实 Provider/凭据/网络；
5. 形成 G6.0 执行记录；
6. 准备 G6.1 的独立授权申请材料，但不执行 G6.1。

## 3. 允许执行

- 读取并引用冻结的 G6.0 文档；
- 记录文档 SHA-256、角色与日期；
- 形成 `G6_0_EXECUTION_RECORD.md`；
- 进行文档级检查；
- 准备 G6.1 申请材料，不执行 G6.1；
- 运行 `npm run test:docs`、`npm run arch:lint` 作为文档/架构检查。

## 4. 明确禁止

- 连接 Ollama / DeepSeek；
- 使用真实 API Key / Approval Token；
- 做真实网络出口、DNS、Socket、代理测试；
- 修改 P1/P2 冻结设计；
- 修改 G6.0 冻结文档（变更需独立变更申请）；
- 修改生产代码；
- 启动 G6.1–G6.6、P3–P6；
- 启动发布安全门禁；
- 创建 commit/tag/push，除非另行授权。

## 5. 执行记录要求

`G6_0_EXECUTION_RECORD.md` 必须记录：

```text
date
scope_document
scope_document_sha256
freeze_record
freeze_record_sha256
applicant
phase_approver
execution_lead
independent_reviewer
independent_review_limitation
g6_1_authorization_status = NOT_AUTHORIZED
real_provider_used = false
real_credentials_used = false
real_network_test_used = false
production_code_changed = false
result = PASS | FAIL | BLOCKED
```

## 6. 退出条件

1. G6.0 冻结文档哈希已记录；
2. 四个角色已指定或明确披露角色重合限制；
3. 确认未接真实 Provider/凭据/网络；
4. 确认未修改 P1/P2 与生产代码；
5. G6.0 执行记录签署；
6. G6.1 仍未授权；
7. 未 commit/tag/push，除非另行授权。

## 7. G6.0 执行后的边界

G6.0 执行通过后：

- 只进入 G6.1 的独立授权申请；
- 不自动授权 G6.1；
- 不自动授权 Ollama/DeepSeek；
- 不自动授权真实凭据、网络或生产实现；
- 不改变 HEAD `154d6ac` 或 P1/P2 冻结基线。

## 8. 授权申请

| 项 | 内容 |
|---|---|
| 申请阶段 | G6.0 执行 |
| 申请范围 | 文档基线、角色、执行记录、G6.1 申请材料准备 |
| 是否执行真实 Provider | 否 |
| 是否使用真实凭据 | 否 |
| 是否做真实网络测试 | 否 |
| 是否修改生产代码 | 否 |
| 是否修改 P1/P2 冻结设计 | 否 |
| 是否进入 G6.1 | 否，另行申请 |
| 是否包含发布 | 否 |
| 申请人 | |
| 申请日期 | |
| 阶段批准人 | |
| 执行负责人 | |
| 独立验收人 | |
| 独立验收限制 | 如角色重合，必须如实披露 |
| 批准决定 | ☐ 批准　☐ 有条件批准　☐ 不批准 |
| 批准日期 | |
| 条件/保留意见 | |

未获书面批准前，不执行 G6.0 阶段治理动作，不创建执行记录，不进入 G6.1。
