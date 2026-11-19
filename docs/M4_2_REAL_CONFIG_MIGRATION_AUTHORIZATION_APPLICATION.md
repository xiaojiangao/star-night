# M4.2 真实本地配置迁移授权申请

> 日期：2026-11-19
> 状态：**M4.2 PASS / CLOSED（2026-11-19）；M4.3 未授权；不提交、不打 tag、不推送。**
> 依据：
> - `docs/M4_PROVIDER_STORAGE_CODE_REVIEW_RECORD.md`（PASS_WITH_RESERVATIONS）
> - `docs/M4_1_LOCAL_CONFIG_ACCEPTANCE_RECORD.md`（隔离环境 + 假 Key，PASS）
> - `docs/M4_2_PRE_EXECUTION_CHECKLIST.md`
> 范围：只授权使用已审查的 safeStorage 实现，迁移本机现有 `providers.json` 中的旧凭据到 v2 格式

## 0. 当前状态

| 项 | 状态 |
|---|---|
| M4 代码审查 | PASS_WITH_RESERVATIONS |
| M4.1 隔离验收 | PASS |
| M4.2 真实迁移 | **未授权、未执行** |
| M4.3 真实 Provider 连通性 | 未授权 |
| 真实 DeepSeek Key | 未授权 |
| 真实网络 / Provider | 未授权 |
| Commit / Tag / Push | 未授权 |

## 1. 申请目的

只授权一件事：

> 使用当前已审查的 safeStorage 实现，将本机现有 `providers.json` 中的旧凭据迁移到 v2 格式。

不包含：

- 新增、替换或验证真实 API Key；
- 发起 DeepSeek、Ollama 或其他 Provider 网络连接；
- 输出、展示或读取明文 Key；
- 修改生产代码；
- 提交、打 tag 或推送。

## 2. 授权基线绑定

本申请绑定以下代码基线，避免授权后出现未审查代码变更：

```text
HEAD: 93ef8bbcd1d019a2e4404dc26e7d7c4c87771596
```

审查涉及的代码文件（只读，不改动）：

```text
src/core/provider-config.js           git blob: f10f617ac131e0654e4599fd9f464c4d37c4766f
src/server.js                         git blob: 040a9261037210f6a3f41dfe73334fecba1c88c6
desktop/main.js                       git blob: f88a8215b9f25b7b2f0698894e9607d60255fcf5
desktop/safe-storage-backend.js       git blob: 09d98a3a1f38dc3b6658c8512f56e9c81034f191
tests/m4-provider-config.test.mjs     git blob: 271664a7f0206f8e5e435fa614e66ea93fd06b5d
```

执行前必须重新核验：

1. `git rev-parse HEAD` 等于上述基线；
2. 上述文件的 Git blob 或 SHA-256 与基线一致；
3. `git status --porcelain` 仅包含本次审查/授权文档，或为空；
4. 任何 `src/`、`desktop/`、`tests/m4-*` 变更都必须停止并重新审查。

当前工作区只允许的未提交文档：

```text
M docs/M4_1_LOCAL_CONFIG_ACCEPTANCE_RECORD.md
M docs/M4_2_PRE_EXECUTION_CHECKLIST.md
?? docs/M4_PROVIDER_STORAGE_CODE_REVIEW_RECORD.md
?? docs/M4_2_REAL_CONFIG_MIGRATION_AUTHORIZATION_APPLICATION.md
?? artifacts/   # 本地证据，不进入 Git
```

如果执行前发现新的代码变更，授权自动失效。

## 3. 允许执行

1. 关闭所有 StartNight Electron 实例，确认单实例约束；
2. 在实际执行迁移的 **Electron 主进程上下文**中确认 safeStorage 可用，后端为 `electron-safe-storage`；不得仅用独立探针、独立进程或隔离验收进程的检测结果代替主进程上下文验证；
3. 备份现有配置到仓库外受保护目录：
   - `providers.json`（若存在）
   - `provider.key`（若存在）
   - 记录路径、大小、SHA-256、备份时间；
4. 通过已审查的迁移路径执行一次迁移；
5. 迁移后仅验证：
   - 配置文件为 v2 结构；
   - 凭据字段为 v2 密文；
   - 后端标识为 `electron-safe-storage`；
   - 配置可重新加载；
   - 凭据可由 safeStorage 解密；
   - 不输出凭据内容。
6. 保留 `provider.key`，不自动删除；
7. 记录布尔值、结构元数据、文件哈希与结果码，不记录明文/密文/真实 Key。

## 4. 明确禁止

- 发起 DeepSeek、Ollama 或其他 Provider 网络连接；
- 新增、替换或验证真实 API Key；
- 读取、展示、输出、复制或导出明文 Key；
- 导出或提交密文、真实配置文件或 `provider.key`；
- 手工编辑 `providers.json` 或伪造迁移结果；
- 修改 `src/`、`desktop/`、测试或安全存储实现；
- WSL/Linux 进程直接访问 Windows DPAPI；
- 自动删除 `provider.key`；
- 在迁移失败后继续执行后续步骤；
- commit、tag、push；
- 启动 M4.3 或真实 Provider 连通性测试。

## 5. 失败与停止条件

出现以下任一情况，立即停止，保留原文件与失败证据：

1. HEAD 或代码文件哈希与授权基线不一致；
2. 工作区存在未审查的代码变更；
3. 存在多个 Electron 实例或单实例约束无法确认；
4. safeStorage 不可用，或后端不是 `electron-safe-storage`；或仅在独立探针中可用、未在实际 Electron 主进程上下文验证；
5. 备份未完成或备份哈希无法复核；
6. v1 解密失败、v2 加密失败或验证失败；
7. 迁移写入失败或 rename 失败；
8. 迁移后配置无法重新加载或凭据无法解密；
9. 发现任何明文 Key 出现在日志、报告、终端或临时文件；
10. 需要真实网络或 Provider 才能继续。

失败时不得手工修补、不得覆盖原文件、不得删除备份或 `provider.key`。

## 6. 证据要求

证据目录位于仓库外，例如：

```text
C:\p2-evidence\m4_2_real_migration\<timestamp>\
```

至少包含：

```text
M4_2_PREFLIGHT.json      # HEAD、git status、代码文件哈希、主进程 safeStorage 状态
M4_2_BACKUP.json         # 备份路径、大小、SHA-256、时间（不包含内容）
M4_2_RESULT.json         # 迁移结果、布尔值、错误码、验证结果
M4_2_REPORT.md           # 脱敏报告
```

`M4_2_PREFLIGHT.json` 必须包含实际 Electron 主进程上下文的检测证据（例如主进程记录的布尔值与后端标识），不能只引用独立探针结果。

约束：

- 不包含明文 Key、密文、真实配置文件内容或 `provider.key`；
- 不将证据提交进 Git；
- 报告只写结果与边界，不写凭据内容；
- 迁移失败时保留失败证据，不手工改成 PASS。

## 7. 验收标准

1. 迁移只使用已审查代码，HEAD 与文件哈希匹配授权基线；
2. 备份完成且可复核；
3. 迁移为单次内存转换 + 单次原子写入，不出现明文中间落盘；
4. 迁移后配置为 v2、后端为 `electron-safe-storage`；safeStorage 验证来自实际执行迁移的 Electron 主进程上下文；
5. 配置可重新加载，凭据可解密，且不输出凭据内容；
6. `provider.key` 保留；
7. 未发起任何 Provider 网络连接；
8. 未新增/替换/验证真实 API Key；
9. 失败时原文件保持不变；
10. 证据与报告脱敏，不进入 Git。

## 8. 授权申请表

| 项 | 内容 |
|---|---|
| 申请阶段 | M4.2 真实本地配置迁移 |
| 授权基线 | `93ef8bbcd1d019a2e4404dc26e7d7c4c87771596` |
| 范围 | 仅迁移本机现有旧凭据到 v2 |
| 真实 Provider 连接 | 否 |
| 新增/替换真实 Key | 否 |
| 明文 Key 读取/输出 | 否 |
| 修改生产代码 | 否 |
| 自动删除 provider.key | 否 |
| 提交 / Tag / Push | 否 |
| 申请人 | |
| 申请日期 | |
| 批准决定 | ☑ 有条件批准（仅 M4.2） |
| 批准人 | 项目负责人 |
| 批准日期 | 2026-11-19 |
| 条件/保留意见 | 见 §8.1 |

### 8.1 正式授权记录（2026-11-19）

批准范围仅限 M4.2：

| 项 | 决定 |
|---|---|
| M4.2 申请文档 | PASS |
| 授权范围 | 仅本机现有配置迁移 |
| 代码基线 | HEAD `93ef8bb` + 审查文件 blob 核验 |
| 真实 Provider 连接 | 不授权 |
| 真实 Key 验证 | 不授权 |
| 代码修改 / Commit / Tag / Push | 不授权 |
| 实际迁移执行 | 需明确启动后进行 |
| M4.3 | 不授权 |

批准条件：

1. safeStorage 可用性必须在**实际执行迁移的 Electron 主进程上下文**中验证，不能仅用独立探针或隔离进程结果代替；
2. 执行前必须核验 HEAD、审查文件 blob/SHA-256 与 `git status --porcelain`，任何代码变更使授权失效；
3. 迁移前必须完成仓库外备份并记录 SHA-256；
4. 迁移失败立即停止，保留原文件与备份，不手工修补；
5. 不连接 DeepSeek/Ollama 或其他 Provider，不新增/替换/验证真实 Key，不读取或输出明文 Key；
6. 不修改生产代码，不自动删除 `provider.key`；
7. 本次只执行 M4.2，不顺带推进 M4.3；
8. 不 commit、不 tag、不 push。

本记录是授权记录，不自行执行迁移；实际迁移需由执行人在确认环境后明确启动。

未获得书面批准前：

- 不执行真实迁移；
- 不读取真实 `providers.json` 内容；
- 不启动 M4.3；
- 不提交、不打 tag、不推送。

## 9. 执行记录

> 待批准后填写。

| 项 | 值 |
|---|---|
| 执行状态 | **M4.2 PASS / CLOSED（2026-11-19）** |
| 真实配置路径 | `C:\Users\86153\.startnight\providers.json` |
| 路径核验 | 与迁移执行路径一致；`STARTNIGHT_HOME` 未设置；`AppData\Roaming\startnight` 下无第二份配置 |
| 迁移后哈希核验 | `8532065e98a4d4ddd2885c1c583133bb1c94264c0bcc98a630727beed4526e92`，与迁移结果一致 |
| 授权基线 HEAD | `93ef8bbcd1d019a2e4404dc26e7d7c4c87771596` |
| 执行前 HEAD / 工作区状态 | HEAD 匹配；仅 docs/ 与 artifacts/ 变更 |
| 审查文件 blob | 全部匹配授权基线 |
| 备份路径与哈希 | `C:\p2-evidence\m4_2_real_migration\20261119T144606Z-r2\backup\`；`providers.json` `8e58712f…`，`provider.key` `5883f058…` |
| 迁移结果 | `migrated`；1 个 v1 字段 → 1 个 v2 字段 |
| 是否 v2 / electron-safe-storage | 是 / 是 |
| 配置重载 / 解密验证 | PASS（profile 数 1；`key_errors=0`） |
| `provider.key` | 未删除，哈希未变 |
| 是否发生 Provider 网络请求 | 否 |
| 证据目录 | `C:\p2-evidence\m4_2_real_migration\20261119T144606Z-r2\` |
| 失败预检尝试（保留） | `C:\p2-evidence\m4_2_real_migration\20261119T144510Z\`（脚本解析错误，配置未修改） |
| 专项报告 | 证据目录内 `M4_2_REPORT.md` |
| 路径核验证据 | 证据目录内 `M4_2_PATH_VERIFICATION.json` |
| 验收记录 | `docs/M4_2_ACCEPTANCE_RECORD.md` |
| reviewer | 项目负责人 |
| review_status | `ACCEPTED` |

## 10. 一句话

**本申请只授权把本机现有旧凭据安全迁移到 v2，不授权真实 Key 验证、Provider 连接、代码修改或提交。**
