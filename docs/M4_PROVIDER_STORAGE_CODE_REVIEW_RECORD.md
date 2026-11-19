# M4 Provider 安全存储迁移代码审查记录

> 日期：2026-11-19
> 范围：M4 Provider 凭据迁移到 Electron safeStorage
> 结论：**PASS_WITH_RESERVATIONS（代码审查收口，不追加整改）**
> 审查依据：用户提供的代码、diff 与测试证据；**不是**独立读取仓库或重新运行 636 项测试。
> 不包含：真实 `providers.json` 迁移、真实 DeepSeek Key、真实 Provider 连接。

## 1. 审查结论

| 项 | 结果 |
|---|---|
| 混合格式迁移 | PASS |
| 单次内存转换 + 单次原子写入 | PASS |
| 明文中间态落盘 | 未发现 |
| Electron 模式禁止 v1 运行时回退 | PASS |
| safeStorage 不可用且存在待迁移凭据 | PASS（失败关闭） |
| v1 解密 / v2 加密 / 验证失败 | PASS（不覆盖旧文件） |
| rename 失败 | PASS（故障注入，旧文件字节不变） |
| CLI 兼容旧 AES | PASS |
| Server Store / Router 实例隔离 | PASS（上一轮已按新结构核对） |
| fsync 错误处理 | PASS（Windows 限定忽略范围） |
| 同步 safeStorage API | 技术债，保留，不阻断 |
| M4 测试 | 18/18 PASS（报告值） |
| 全量测试 | 636/636 PASS（报告值） |
| 架构检查 | PASS（报告值） |

**代码审查结论：PASS_WITH_RESERVATIONS。**

## 2. 混合格式迁移审查

重点核对三处，相互印证：

1. **构造函数**
   - `migrateLegacy: true` 时只调用 `_migrateLegacy()`；
   - 迁移后不会执行 `needsMigration` 对应的第二次 `_persist()`；
   - 注释与代码一致：“one in-memory conversion and one atomic write”。

2. **`_migrateLegacy()`**
   - v1 密文与历史明文在同一个 `profiles.map()` 中处理；
   - 全部解密、加密、验证完成后，才调用一次 `_writeConfig()`；
   - 任一验证失败抛出 `LEGACY_SECRET_MIGRATION_FAILED`，不写入新文件。

3. **`renameConfigFile` 测试钩子**
   - 在真正 rename 前检查临时文件；
   - 确认临时文件中没有明文 Key；
   - 断言只发生一次配置写入。

已有密文与明文副本并存时：

- 先验证密文可解密；
- 验证通过后删除明文副本；
- 验证失败则保留原文件并中止迁移。

该策略正确。

## 3. 其他边界

| 边界 | 结论 |
|---|---|
| Electron 模式禁止 v1 运行时回退 | 通过 |
| safeStorage 不可用且存在待迁移凭据 | 失败关闭，抛出 `SECRET_BACKEND_UNAVAILABLE` |
| v1 解密、v2 加密或验证失败 | 不覆盖旧文件 |
| rename 失败 | 故障注入验证旧文件字节不变 |
| CLI 继续兼容旧 AES | 通过 |
| Server Store / Router 实例隔离 | 通过（上一轮核对） |
| fsync 错误处理 | 仅 Windows 限定忽略范围 |
| 同步 safeStorage API | 保留为技术债，不阻断 |

## 4. 保留事项（非阻断）

当前 `_writeConfig()` 临时文件名为：

```js
const temp = `${this.filePath}.${process.pid}.tmp`;
```

若同一进程内有多个 Store 实例同时写同一个 `providers.json`，可能复用相同临时文件名。

当前缓解：

- 桌面应用有单实例约束；
- Server 依赖隔离已完成。

未来若允许同进程多 Server 共享同一个 Provider 配置文件，应考虑：

- 文件级写入锁；或
- 唯一临时文件名（包含随机/唯一后缀）；
- 防止并发更新互相覆盖。

本项记录为工程注意事项，**不要求扩大当前整改范围**。

## 5. 授权边界

本次仅为代码审查收口：

- **不代表**真实 `providers.json` 已迁移；
- **不代表**真实 DeepSeek Key 已验证；
- **不代表**真实 Provider 连接已执行；
- **不代表** M4.2 已获执行授权；
- 真实配置迁移、真实 Key、Provider 网络连接仍需单独授权。

## 6. 下一步

1. 本审查记录归档；
2. M4.2 真实本地配置迁移需单独授权；
3. 授权前不得读取或使用真实 Key，不得连接 DeepSeek/Ollama；
4. 若存在 v1 真实密文，先停止并单独申请真实迁移授权。

## 7. 签署

| 项 | 内容 |
|---|---|
| 审查阶段 | M4 Provider 安全存储迁移 |
| 审查结论 | `PASS_WITH_RESERVATIONS` |
| 审查人 | 项目负责人（本会话评审） |
| 审查日期 | 2026-11-19 |
| 审查依据 | 用户提供的代码、diff 与测试证据；非独立本地读取/复跑 |
| 保留意见 | 同进程多 Store 临时文件名冲突风险，非阻断 |
| 真实迁移授权 | **未授权** |
| 真实 Provider 连接 | **未授权** |
