# M4.2 真实本地配置迁移正式验收记录

> 日期：2026-11-19
> 阶段：M4.2 — 真实本地配置迁移
> 决定：**M4.2 PASS / CLOSED**
> 适用范围：仅限本机现有 `providers.json` 旧凭据迁移到 Electron safeStorage v2
> 依据：
> - `docs/M4_PROVIDER_STORAGE_CODE_REVIEW_RECORD.md`（PASS_WITH_RESERVATIONS）
> - `docs/M4_1_LOCAL_CONFIG_ACCEPTANCE_RECORD.md`（PASS）
> - `docs/M4_2_REAL_CONFIG_MIGRATION_AUTHORIZATION_APPLICATION.md`
> - 执行证据：`C:\p2-evidence\m4_2_real_migration\20261119T144606Z-r2\`
> 验收依据说明：基于执行记录、路径核验证据与哈希记录；**未直接读取本机证据文件**。

## 1. 验收结论

| 验收项 | 结论 |
|---|---|
| 授权 HEAD 与代码基线 | PASS |
| 审查文件 blob | PASS |
| 迁移前仓库外备份 | PASS |
| 实际 Electron 主进程 safeStorage | PASS |
| 迁移目标为真实应用配置 | PASS |
| 迁移前后文件哈希记录 | PASS |
| v1 → v2 转换 | PASS |
| 明文凭据清除 | PASS |
| 同进程重新加载、解密验证 | PASS |
| `provider.key` 保留 | PASS |
| 迁移失败/预检失败证据保留 | PASS |
| Provider 网络隔离 | PASS |
| 未修改代码、未提交 | PASS |

**M4.2 正式结论：PASS / CLOSED（2026-11-19）。**

## 2. 关键事实

实际应用配置路径：

```text
C:\Users\86153\.startnight\providers.json
```

路径核验：

- 与迁移执行路径一致；
- `STARTNIGHT_HOME`（User/Machine）均未设置；
- `AppData\Roaming\startnight` 下不存在第二份 `providers.json` / `provider.key`。

迁移后哈希：

```text
providers.json:
  8532065e98a4d4ddd2885c1c583133bb1c94264c0bcc98a630727beed4526e92

provider.key（未变）:
  5883f058646f02cd3615ba536b934aee9d08f8b50360508bcb3693bf3b0e244b
```

迁移前后结构：

| 项 | 迁移前 | 迁移后 |
|---|---|---|
| version | 2 | 2 |
| profile_count | 1 | 1 |
| v1 字段 | 1 | 0 |
| v2 字段 | 0 | 1 |
| 明文字段 | 0 | 0 |
| backend | — | `electron-safe-storage` |
| 解密错误 | — | 0 |

核验期间：

- 未发生第二次迁移；
- 未发生写入；
- 未启动完整应用；
- 未连接任何 Provider。

## 3. 证据索引

```text
C:\p2-evidence\m4_2_real_migration\20261119T144606Z-r2\
  M4_2_BACKUP.json
  M4_2_PREFLIGHT.json
  M4_2_RESULT.json
  M4_2_PATH_VERIFICATION.json
  M4_2_REPORT.md
  SHA256SUMS.txt
  backup\providers.json
  backup\provider.key
  run-m42.cjs
  processes.json
```

失败预检尝试保留、不计入验收：

```text
C:\p2-evidence\m4_2_real_migration\20261119T144510Z\
  原因：脚本解析 git status 前导空格错误
  配置未被修改
```

## 4. 验收边界

本次验收确认：

1. 真实应用配置中的旧 v1 密文字段已迁移为 v2 `electron-safe-storage`；
2. 无明文残留，`provider.key` 保留且哈希未变；
3. 迁移前后有可复核的仓库外备份与哈希；
4. 迁移与验证在 Electron 主进程上下文中完成；
5. 未连接 DeepSeek/Ollama 或其他 Provider。

**不表示：**

- 真实 DeepSeek/Ollama/Provider 连接已验证；
- 真实 API Key 的有效性已验证；
- M4.3 已授权或已执行；
- 生产 Provider 集成已验证。

## 5. 阶段状态

| 项 | 状态 |
|---|---|
| M4 代码审查 | PASS_WITH_RESERVATIONS |
| M4.1 隔离验收 | PASS |
| M4.2 真实迁移 | **PASS / CLOSED** |
| M4.3 Provider 连通性 | 未授权、未执行 |
| 真实 Key 验证 | 未授权 |
| Commit / Tag / Push | 未执行 |

## 6. 验收签署

| 项 | 内容 |
|---|---|
| 验收阶段 | M4.2 真实本地配置迁移 |
| 验收结论 | PASS / CLOSED |
| 验收人 | 项目负责人（2026-11-19 独立复核） |
| 验收依据 | 执行记录、路径核验结果与证据摘要；未直接读取本机证据文件 |
| 保留意见 | 仅限本机现有配置迁移；M4.3 与真实 Provider 连接未授权 |

## 7. 一句话

**M4.2 已完成并关闭：真实应用 `~/.startnight/providers.json` 的旧凭据已迁移为 v2 `electron-safe-storage`，备份、哈希与路径核验齐全；M4.3 与真实 Provider 连接仍需单独授权。**
