# M4.3 真实 Provider 连通性授权申请

> 日期：2026-11-19
> 状态：**M4.3 PASS / CLOSED（2026-11-19）；M4.4 未授权；不提交、不打 tag、不推送。**
> 依据：
> - `docs/M4_2_ACCEPTANCE_RECORD.md`（M4.2 PASS / CLOSED）
> - `docs/M4_PROVIDER_STORAGE_CODE_REVIEW_RECORD.md`（PASS_WITH_RESERVATIONS）
> - `docs/M4_2_REAL_CONFIG_MIGRATION_AUTHORIZATION_APPLICATION.md`
> 范围：仅一次最小 DeepSeek 连通性检查；不包含 Ollama、工具调用、知识库、文件数据或其他 Provider

## 0. 当前状态

| 项 | 状态 |
|---|---|
| M4 代码审查 | PASS_WITH_RESERVATIONS |
| M4.1 隔离验收 | PASS |
| M4.2 真实配置迁移 | PASS / CLOSED |
| M4.3 Provider 连通性 | **未授权；本申请唯一请求** |
| 真实 Key 轮换/替换 | 未授权 |
| Ollama / 其他 Provider | 未授权 |
| 工具调用 / Agent Runtime / 文件数据 | 未授权 |
| Commit / Tag / Push | 未授权 |

## 1. 申请目的

申请一次最小真实连通性检查：

> 使用 M4.2 已迁移到 Electron safeStorage v2 的本机配置，通过已审查的 Provider 代码，向当前配置的 DeepSeek Endpoint 发起一次非流式、无工具的最小请求，确认网络连通和凭据可用于该请求。

只证明“连通性 + 当前配置可用于一次最小请求”；不证明 Provider 全面兼容、工具调用、结构化输出、长上下文、成本或稳定性。

## 2. 当前配置（非敏感元数据）

```text
provider: deepseek
model: deepseek-chat
baseUrl: https://api.deepseek.com
profile_count: 1
config_path: C:\Users\86153\.startnight\providers.json
```

环境变量中 `DEEPSEEK_API_KEY` / `DEEPSEEK_BASE_URL` 未设置；本次只使用本地配置中的凭据。

## 3. 授权基线

```text
HEAD: 93ef8bbcd1d019a2e4404dc26e7d7c4c87771596
config_sha256: 8532065e98a4d4ddd2885c1c583133bb1c94264c0bcc98a630727beed4526e92
```

相关代码文件（只读）：

```text
src/core/provider.js               git blob: 053c34d37bce8648aa87c2419de5cbf1729755ad
src/core/model-router.js           git blob: 6fdf362fb44401458fe4333443d5292b16a133c8
src/core/providers/openai.js       git blob: 58994a929341c0be6dc8cf28f6d05dc64f5d0377
src/core/providers/http.js         git blob: a1639351a0d5063599728256f2e1c3586201f04c
src/core/provider-config.js        git blob: f10f617ac131e0654e4599fd9f464c4d37c4766f
desktop/safe-storage-backend.js    git blob: 09d98a3a1f38dc3b6658c8512f56e9c81034f191
```

执行前必须核验 HEAD、代码文件 blob、`providers.json` 哈希与 `git status --porcelain`；任何代码变更使授权失效。

## 4. 允许执行

1. 在 Electron 主进程上下文确认 safeStorage 可用（后端 `electron-safe-storage`）；
2. 读取真实配置，解析默认 DeepSeek profile；
3. 使用已审查的 `createProvider` / `OpenAICompatibleTransport.generate` 发起**一次**非流式请求：

```text
provider: deepseek
model: deepseek-chat
prompt: "Reply with the single word: OK"
max_tokens: 8
stream: false
tools: none
system prompt: none
用户数据 / 文件 / 知识库: none
```

4. **实际 HTTP 请求次数必须 ≤ 1**：
   - 直接使用 `createProvider` / `OpenAICompatibleTransport.generate`，不经过带自动重试的 resilient wrapper；
   - 在 test-only 执行脚本中为 `fetchImpl` 增加计数器；第二次 fetch 调用必须直接失败并记录违规；
   - 禁止 Provider 层、HTTP Transport 层的自动重试；
   - 不进行备用 Endpoint、备用模型或 Provider 回退；
   - 不因超时、连接中断、429/5xx 或响应异常自动再次发送；
   - 以实际 HTTP 请求次数为准，必须不超过 1 次。
5. 只记录非敏感结果：
   - 是否成功；
   - Provider / model；
   - 请求耗时；
   - `http_attempt_count`（必须 ≤1）；
   - usage tokens（如返回）；
   - 响应长度与是否为预期 `OK`；
   - 错误分类/错误码；
   - 不记录 prompt 或响应原文，不记录 Key。
6. 请求完成后只读核验配置完整性：
   - `providers.json` SHA-256 与执行前一致；
   - `provider.key` 未被修改；
   - 配置未被自动更新；
   - 没有新增或替换凭据。
7. 生成脱敏证据与报告，放在仓库外。

## 5. 明确禁止

- 不发起第二次实际 HTTP 请求；不自动重试；
- 不做备用 Endpoint、备用模型或 Provider 回退；
- 不调用 DeepSeek 以外的 Provider；
- 不使用 Ollama，即使 `OLLAMA_HOST` 已设置；
- 不进行工具调用、ToolCall、Agent Runtime、知识库检索或文件读取；
- 不发送用户数据、项目数据、文件内容或对话历史；
- 不读取、展示、输出、复制或导出明文 Key；
- 不新增、替换、轮换或审计真实 API Key；
- 不修改生产代码、配置或 Provider；
- 不启动 M4.4、UI 端到端或 Provider 全面兼容测试；
- 不 commit、不 tag、不 push。

## 6. 停止条件

出现以下任一情况，立即停止并保留失败证据：

1. HEAD、代码 blob、配置哈希或工作区与授权基线不一致；
2. 配置文件路径不是 `C:\Users\86153\.startnight\providers.json`；
3. 默认 profile 不是 `deepseek` / `deepseek-chat` / `https://api.deepseek.com`；
4. safeStorage 不可用，或无法在 Electron 主进程解密凭据；
5. 请求超时、网络失败、401/403、429、5xx 或空响应；
6. 出现任何 Key 泄漏到日志、终端、报告或证据的迹象；
7. 响应需要重试才能判断；
8. 实际 HTTP 请求次数超过 1，或执行脚本检测到任何重试/回退尝试；
9. 请求前后配置哈希不一致，或 `provider.key` 被修改；
10. 需要发送用户数据/文件/工具才能继续。

失败后不自动重试、不换 Key、不换 Provider、不修改配置。

## 7. 证据要求

证据目录位于仓库外，例如：

```text
C:\p2-evidence\m4_3_provider_connectivity\<timestamp>\
  M4_3_PREFLIGHT.json
  M4_3_RESULT.json
  M4_3_REPORT.md
  SHA256SUMS.txt
```

`M4_3_PREFLIGHT.json`：

- HEAD、代码 blob、git status；
- 配置路径、配置哈希；
- safeStorage 主进程状态；
- provider/model/baseUrl（非敏感）。

`M4_3_RESULT.json`：

- `ok` / `error_class` / `error_code`；
- provider/model；
- `duration_ms`；
- `http_attempt_count`（必须 ≤1）；
- `usage`（如返回）；
- `response_length`；
- `expected_ok_received`；
- `config_integrity`：配置与 `provider.key` 前后哈希、是否被修改；
- 不包含 prompt、响应原文、Key 或密文。

## 8. 验收标准

1. 实际 HTTP 请求次数 ≤1；无自动重试、无备用 Endpoint/模型/Provider 回退；
2. 未使用其他 Provider、Ollama、工具、知识库或用户数据；
3. 请求使用当前配置的 `deepseek-chat`；
4. 成功时记录响应长度与 `expected_ok_received`，不记录响应原文；
5. 失败时记录错误分类/错误码，不自动重试；
6. 未输出或持久化 Key；
7. 未修改代码、配置或 Provider；请求前后 `providers.json` / `provider.key` 哈希一致；
8. 证据位于仓库外，脱敏且可复核；
9. 不把本次连通性通过扩大为 Provider 全面兼容或 M4.4 通过。

## 9. 授权申请

| 项 | 内容 |
|---|---|
| 申请阶段 | M4.3 真实 Provider 连通性 |
| Provider | DeepSeek only |
| Endpoint | `https://api.deepseek.com` |
| Model | `deepseek-chat` |
| 请求数量 | 1 次，非流式，无工具 |
| 实际 HTTP 请求次数 | ≤1 |
| 自动重试 / 备用 Endpoint / 模型回退 | 禁止 |
| 执行后配置完整性核验 | 必须 |
| Prompt | 合成短文本 “Reply with the single word: OK” |
| Max tokens | 8 |
| 用户数据/文件/知识库 | 不使用 |
| Ollama / 其他 Provider | 不授权 |
| Key 读取/输出 | 仅内存解密，不输出 |
| Key 新增/替换/轮换 | 不授权 |
| 代码修改 | 不授权 |
| M4.4 / UI 端到端 | 不授权 |
| Commit / Tag / Push | 不授权 |
| 申请人 | |
| 申请日期 | |
| 批准决定 | ☑ 有条件批准（仅 M4.3） |
| 批准人 | 项目负责人 |
| 批准日期 | 2026-11-19 |
| 条件/保留意见 | 见 §9.1 |

### 9.1 正式授权记录（2026-11-19）

有条件批准 M4.3，仅限一次 DeepSeek 最小连通性请求。

补充执行约束：

1. **一次请求 = 一次实际 HTTP 发出**
   - 禁用 Provider 层与 HTTP Transport 层自动重试；
   - 不做备用 Endpoint、备用模型或 Provider 回退；
   - 超时、连接中断、429/5xx 或异常响应均不自动重发；
   - 执行脚本为 `fetchImpl` 计数，第二次 fetch 直接失败；
   - 以实际 HTTP 请求次数为准，必须 ≤1。
2. **执行后配置完整性核验**
   - `providers.json` SHA-256 与执行前一致；
   - `provider.key` 未被修改；
   - 配置未被自动更新；
   - 没有新增或替换凭据。

批准范围：

| 项 | 决定 |
|---|---|
| Provider / Endpoint / Model | DeepSeek / `api.deepseek.com` / `deepseek-chat` |
| 请求 | 1 次，非流式，无工具 |
| Max tokens | 8 |
| 用户数据/文件/知识库 | 不使用 |
| Key 操作 | 仅内存解密 |
| 自动重试/回退 | 禁止 |
| 代码修改 | 禁止 |
| M4.4 | 不授权 |
| Commit / Tag / Push | 不授权 |

本记录是批准记录，**不是执行启动指令**。项目负责人明确启动前不发起任何真实网络请求。

未获得书面批准前：

- 不发起真实 Provider 请求；
- 不读取真实配置中的凭据；
- 不启动 Ollama 或其他 Provider；
- 不提交、不打 tag、不推送。

## 10. 执行记录

> 待批准后填写。

| 项 | 值 |
|---|---|
| 执行状态 | **M4.3 PASS / CLOSED（2026-11-19）** |
| `run_id` / 证据 ID | `m4_3_provider_connectivity-20261119T152201Z` |
| 授权 HEAD | `93ef8bbcd1d019a2e4404dc26e7d7c4c87771596` |
| 执行前 HEAD / 工作区 | HEAD 匹配；仅 docs/ 与 artifacts/ 变更 |
| safeStorage 主进程 | PASS（`electron-safe-storage`） |
| Provider / Model | `deepseek` / `deepseek-chat` |
| 实际 HTTP 请求次数 | **1** |
| 自动重试 / 回退 | 未发生 |
| 结果 | 成功；收到预期 `OK`；响应长度 2；usage 11 / 1；530 ms |
| 错误分类 | none |
| 配置完整性 | `providers.json` 与 `provider.key` 哈希前后一致 |
| 证据目录 | `C:\p2-evidence\m4_3_provider_connectivity\20261119T152201Z\` |
| 专项报告 | 证据目录内 `M4_3_REPORT.md` |
| reviewer | 项目负责人 |
| review_status | `ACCEPTED` |
| 收尾说明 | 按最小范围收尾，不扩展 Provider 安全门禁；M4.4 未授权 |

## 11. 一句话

**本申请只授权一次最小 DeepSeek 连通性请求，不授权其他 Provider、工具、用户数据、Key 输出或任何代码修改。**
