# M4.2 执行前检查清单

> 日期：2026-11-19
> 状态：**M4.2 PASS / CLOSED（2026-11-19）；M4.3 未授权**
> 代码审查：**PASS_WITH_RESERVATIONS**（见 `docs/M4_PROVIDER_STORAGE_CODE_REVIEW_RECORD.md`）。
> 授权申请：`docs/M4_2_REAL_CONFIG_MIGRATION_AUTHORIZATION_APPLICATION.md`（已执行，待验收）。
> 证据：`C:\p2-evidence\m4_2_real_migration\20261119T144606Z-r2\`。
> 目标：本机真实 Key 的安全存储闭环验证，不进行 Provider 网络连接
> 不包含：M4.3 真实 Provider 连通性

## 1. 执行边界

允许：

- 用户本人通过应用凭据输入界面输入真实 Key
- 本机 Electron safeStorage 加密和解密
- 应用完全退出后重新启动
- 修改、删除本机 Provider profile
- 输出布尔值、脱敏 UI、文件结构元数据
- 本地安全边界检查

禁止：

- 助手读取真实 Key
- 将 Key 粘贴到聊天、报告、终端或环境变量
- 请求 DeepSeek API
- 连接 Ollama 或其他真实 Provider
- 导出明文、密文或真实配置文件
- 在未授权情况下执行 v1 → v2 真实迁移
- 将真实配置、Key、密文加入 Git
- 用模拟结果代替真实运行结果

## 2. 执行前检查

### 2.1 环境与实例

- [ ] 确认 M4.1 已提交并归档
- [ ] 确认代码审查记录为 `PASS_WITH_RESERVATIONS`，且真实迁移授权已单独书面批准
- [ ] 确认 M4.1 验收结论为 PASS
- [ ] 关闭所有 StartNight Electron 实例
- [ ] 确认没有其他进程占用应用端口或单实例锁
- [ ] 确认当前 Windows 用户与实际使用 DPAPI 的用户一致

### 2.2 配置目录

- [ ] 确认实际 `STARTNIGHT_HOME` 或 `~/.startnight` 路径
- [ ] 不读取 `providers.json` 明文内容
- [ ] 检查 `providers.json` 是否存在 v1 密文
  - 若存在 v1：停止 M4.2，单独申请真实迁移授权
  - 若全为 v2 或无配置：可继续
- [ ] 备份 `providers.json` 和 `provider.key` 到仓库外受保护目录
- [ ] 记录备份时间、路径、文件大小、SHA-256
- [ ] 确认备份目录不在 Git 工作区

### 2.3 safeStorage 与 userData

- [ ] 确认 Electron userData 路径
- [ ] 确认 `safeStorage.isEncryptionAvailable() === true`
- [ ] 确认应用使用 `electron-safe-storage` 后端
- [ ] 确认不启用任何明文降级或 AES 回退
- [ ] 确认 `provider.key` 保留，不删除旧密文

### 2.4 Git 与忽略规则

- [ ] 确认 `.gitignore` 包含 `providers.json`
- [ ] 确认 `.gitignore` 包含 `provider.key`
- [ ] 确认二者未被 Git 跟踪
- [ ] 确认当前工作区没有真实配置、Key 或密文

### 2.5 网络隔离

- [ ] 确认不设置 `DEEPSEEK_API_KEY` / `OPENAI_API_KEY` / `ANTHROPIC_*` 等真实凭据环境变量
- [ ] 将 Ollama 探测指向本地隔离 stub，或确认不触发 Provider 调用
- [ ] 确认 M4.2 不发送任何 Provider 网络请求

## 3. 执行流程

1. 启动真实 Electron 应用。
2. 用户本人在设置页面输入真实 Key。
3. 用户点击保存；助手不读取输入框内容。
4. 验证：
   - 保存成功；
   - UI 只显示 `••••` 加尾号；
   - `providers.json` 使用 v2 密文结构；
   - 不存在明文 `apiKey` / `authToken` 字段；
   - 日志和异常中无 `Bearer` 或 Key 明文。
5. 完全退出应用。
6. 重新启动 Electron 应用。
7. 验证 profile 仍存在、可解密、无 `keyError`。
8. 由用户执行修改或删除；修改需要用户再次手工输入。
9. 复查日志、临时文件、Git 状态和网络边界。
10. 生成只含布尔值和脱敏信息的验收结果。

## 4. 验收结论

只允许以下三种：

- **PASS**：真实 Key 完成输入、加密、落盘、重启、解密和本地使用准备，安全边界检查通过。
- **FAIL**：任一关键环节失败，或发现明文泄露。
- **INCOMPLETE**：证据不足、关键步骤未执行，不能用模拟结果代替真实运行结果。

## 5. 证据要求

允许记录：

- 脱敏 UI 截图
- `apiKeyEnc.v`、`backend`、是否存在 `apiKey` 字段
- 文件存在性、大小、时间、哈希
- 重启前后 profile 存在性
- 安全扫描布尔值
- Git 跟踪状态

禁止记录：

- 真实 Key
- 明文 `apiKey` / `authToken`
- 完整密文
- 真实 `providers.json` 内容
- 包含 `Bearer` 的真实请求头

## 6. 回滚

- 若保存、重启或读取失败：停止执行，保留现场。
- 若真实配置被修改：使用执行前备份恢复，不删除 `provider.key`。
- 若发现明文泄露：立即停止，标记 FAIL，不继续修改或删除现场。
- 不在未授权情况下清理旧密文或迁移真实配置。

## 7. 授权状态

```text
M4.2：未授权
M4.3：未授权
真实 Key：未读取
真实 Provider：未连接
```
