# P2 Mock 与静态契约验证执行授权申请

> 日期：2026-11-18
> 状态：**执行授权申请草案；尚未授权创建测试代码/Mock/夹具；尚未授权执行验证。**
> P1 基线：tag `provider-gate-p1-frozen` → `ceeed35`
> P2 基线：tag `provider-gate-p2-frozen` → `3861675`；设计版本 v2.3.3 / `e4f1559`
> 验证范围依据：`docs/P2_MOCK_VALIDATION_AUTHORIZATION_APPLICATION.md`（2026-11-18 评审通过）
> 变更控制：不修改 P1/P2 冻结文件；不修改生产 Provider/Adapter/ModelRouter。

## 1. 申请目的

在已通过的验证范围、矩阵、证据格式与退出标准基础上，申请**执行授权**：

- 创建仅用于测试的 Mock Provider/Transport、测试夹具与静态检查。
- 执行 `static` 与 `mock` 两层验证。
- 生成 P2-C-01～P2-C-56 的执行证据与报告。

本申请不申请：

- 生产 Provider/Adapter/ModelRouter 实现；
- 真实 Ollama/DeepSeek 或其他 Provider 接入；
- 真实凭据、真实网络请求；
- `subprocess`、`network`、`real_provider` 层级验证；
- P3～P6、发布安全门禁、C4/Office/PDF/多文件 Agent。

## 2. 申请授权范围

### 2.1 允许创建/修改的文件范围

| 范围 | 允许内容 |
|---|---|
| `tests/p2-contract/*.test.mjs` | 契约验证测试文件 |
| `tests/p2-contract/mock/**` | Mock Provider/Transport 与测试替身 |
| `tests/p2-contract/fixtures/**` | 测试夹具、临时工作区构造器 |
| `tests/p2-contract/static/**` | 静态扫描/权限边界检查 |
| `artifacts/p2-contract/<run-id>/**` | 运行证据（默认不提交） |
| `docs/validation/P2_CONTRACT_VALIDATION_REPORT.md` | 执行完成后的验证报告 |

不得修改：

- `src/**`、`desktop/**`、`renderer/**`；
- `package.json`、lockfile、依赖；
- 数据库迁移、Provider 配置、SecretStore；
- `docs/P2_PROVIDER_CONTRACT_DESIGN.md`、`docs/P2_PROVIDER_CONTRACT_FREEZE_RECORD.md`、P1 冻结文件；
- 任何真实用户数据、凭据或网络配置。

### 2.2 允许执行的命令

```text
node --no-warnings --test --test-concurrency=1 tests/p2-contract/*.test.mjs
node --no-warnings --test --test-concurrency=1 tests/p2-contract/static/*.test.mjs
```

- 首次执行前必须确认 Node 版本支持 `node --test`，并确认当前 Shell 能将上述两个 glob 匹配到预期测试文件；匹配为空、版本不符或 Shell 不支持时停止，不得执行。
- 命令中的 `*` 必须保持字面通配符，不得加反斜杠转义。
- 不新增 npm script，不新增依赖。
- 不执行真实 Provider 命令、网络探测或凭据读取。
- 不执行 `subprocess`/`network`/`real_provider` 层级测试。

### 2.3 测试环境与隔离

- 离线执行；不发起真实网络请求；不读取真实凭据。
- 使用注入的 MockTransport/MockProvider，不调用真实 `fetch`；Mock Transport 不得使用真实网络 API。
- 数据库/文件测试使用临时目录，不接触用户项目、全局配置或生产数据。
- 测试进程必须使用清理后的环境启动，只保留测试运行所需变量。
- 启动前检查 Provider Endpoint、API Key、Auth Token 等敏感环境变量是否存在；发现即停止，不读取、不输出变量值。
- 不得继承 `.env`、Provider 配置文件或 SecretStore。
- 日志、异常、诊断最多记录变量名或存在性，不得输出敏感值。
- 测试环境必须有操作系统级或等效的出站网络阻断；不能只依赖“代码不调用 fetch”。
- 静态扫描检查测试代码不包含真实网络调用路径。
- 无法确认出站隔离有效时，不得开始执行；未观察到网络请求不等于网络隔离已验证。
- 本阶段验证 Mock/静态契约行为，不验证真实网络隔离机制本身。
- 运行环境记录：OS、Node 版本、测试 commit、Mock profile、静态检查版本、实际隔离方式。

## 3. 证据保存与脱敏

- 每条 P2-C 用例按已批准证据格式记录：`case_id`、`design_version`、`test_commit`、环境、步骤、预期/实际、`result`、`verification_level`、`claim_scope`、失败分类、证据路径、时间、复核人。
- 每次运行使用唯一 `run-id`，不得复用或覆盖前一次证据。
- 证据默认保存在 `artifacts/p2-contract/<run-id>/`，不提交。
- 失败证据必须先复制到 `artifacts/p2-contract/<run-id>/`，确认写入成功后才允许清理测试临时工作区。
- 临时工作区清理不得删除 `artifacts`；失败现场至少保留输入、Mock transcript、日志、DB 快照与复现步骤。
- 报告保存到 `docs/validation/P2_CONTRACT_VALIDATION_REPORT.md`，并引用对应证据路径。
- 证据不得包含凭据、Approval Token、真实用户文件内容或未脱敏 Provider 数据。
- 失败样本保留；不得删除或反复重跑掩盖失败。
- `PASS` 只在 `static`/`mock` 层级有效；不得升级为真实网络、真实崩溃恢复或真实 Provider 验证。

## 4. 安全失败与立即停止条件

出现以下任一情况立即停止执行并报告：

- 任何真实网络连接、真实 Provider Endpoint 或凭据读取尝试；
- 修改 P1/P2 冻结文件或生产代码；
- 未授权执行、Approval 绕过、Claim/身份冲突绕过、Locality 出站；
- 发现第二套授权、Claim、执行、写入或恢复机制；
- 安全关键用例 FAIL 或 BLOCKED；
- 测试代码意外引入生产依赖或真实数据。

安全关键用例 BLOCKED 时，本阶段不得判定为完整验证通过；最终状态必须为 `PARTIAL` 或 `BLOCKED`。

## 5. 执行流程

1. 执行前核对 P1/P2 tag、冻结文件未变、环境变量已清理、出站隔离已确认、测试命令 glob 能匹配预期文件。
2. 创建测试目录、Mock、夹具与静态检查（仅限 §2.1）。
3. 运行 §2.2 的 `static`/`mock` 命令。
4. 记录 56 项结果与证据。
5. 生成验证报告，列出 PASS/FAIL/BLOCKED、`verification_level`、`claim_scope`、失败证据与后续责任。
6. 评审签字。
7. 停止；不进入生产实现或真实接入。

## 6. 退出与验收

- P2-C-01～P2-C-56 全部有结果。
- 安全类用例 0 FAIL；安全关键 BLOCKED 必须标记 PARTIAL/BLOCKED。
- 未发现第二套授权/Claim/执行/写入/恢复机制。
- 证据完整、可复核、脱敏。
- 未修改 P1/P2 冻结文件、生产代码、配置或依赖。
- 未连接真实 Provider，未使用真实凭据。
- 执行授权不自动包含真实 Provider 验证或生产实现授权。

## 7. Git 与授权状态

| 事项 | 当前状态 |
|---|---|
| P2 验证申请 | 2026-11-18 评审通过 |
| 本执行授权申请 | 草案，待评审 |
| 创建测试代码/Mock/夹具 | ❌ 未授权 |
| 执行 static/mock | ❌ 未授权 |
| 修改 P1/P2 冻结文件 | ❌ 禁止 |
| 生产 Provider/Adapter/ModelRouter | ❌ 未授权 |
| 真实 Provider / 凭据 / 网络 | ❌ 未授权 |
| subprocess/network/real_provider 验证 | ❌ 未授权 |
| P3～P6 / 发布安全门禁 | ❌ 未启动 |

- 执行授权是否包含 Git 提交，由批准人另行明确；默认不自动提交。
- 执行期间不得创建冻结 tag。
- 执行完成后提交报告，等待下一阶段独立授权。

## 8. 申请结论

请求批准：

1. 在限定目录内创建测试代码、Mock Provider/Transport 与夹具；
2. 执行 `static` 与 `mock` 两层验证；
3. 生成 P2-C-01～P2-C-56 的证据与验证报告；
4. 不进入生产实现、真实 Provider 或 P3～P6。

本申请不构成执行授权；在独立批准前，不得创建测试代码、Mock、夹具或运行验证。
