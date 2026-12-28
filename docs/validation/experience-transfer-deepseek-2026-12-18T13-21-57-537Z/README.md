# 复杂 Episode 自动提炼与正/负向迁移实验（2026-12-18 第二轮）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 代码基线：`04fd6481d065b46548232d0b406be8c1b9592214`（`04fd648`）
- fixture：`deepseek-experience-transfer-v8`
- runId：`transfer-1797599756059`
- 模型：请求与实际服务模型均为 `deepseek-flash`
- 配置：`STARTNIGHT_LEARNING_EXTRACTION_REPEATS=6`、`STARTNIGHT_TRANSFER_REPEATS=2`、`STARTNIGHT_TRANSFER_CATEGORIES=adapt_transfer,negative_transfer_trap`
- 凭据：本机 Electron safeStorage 解密后仅注入子进程环境变量，未输出、未写入仓库

## 重点验收

| 验收标准 | 结果 | 证据 |
|---|---|---|
| 6 次种子都实际使用 `file.search` | 通过 6/6 | 每次 `requiredToolsUsed=["file.search"]`、`missingRequiredTools=[]` |
| 6 次都没有读取两份干扰文件 | 通过 6/6 | 每次 `forbiddenReads=[]` |
| 方法步骤率/完整度超过上轮 1/6 | 提升到 4/6（0.6667） | 上轮均为 0.1667 |
| 提炼步骤有真实工具调用证据 | 通过 | 4 个完整经验各 2 步；search 步骤 1–2 个 `tool_call:` 引用，read 步骤各 5 个引用且与种子读取证据一致 |
| E4/E5 严格通过 | 通过 | E4 12/12、E5 12/12；正向 6/6 adapt、负向 6/6 rejected_fallback；Decision Accuracy 1.0 |

## 自动提炼明细

| 次数 | 种子校验 | Candidate | Claims 绑定/总数 | 方法结构 | 策略步骤 |
|---:|---|---|---:|---|---|
| 1 | 通过（`file.search`，无干扰读取） | 创建成功 | 0/0 | 否（0.786） | 0 |
| 2 | 通过（`file.search`，无干扰读取） | 创建成功 | 5/6 | 是（1.0） | 2 |
| 3 | 通过（`file.search`，无干扰读取） | 创建成功 | 4/4 | 是（1.0） | 2 |
| 4 | 通过（`file.search`，无干扰读取） | 失败：OpenAI 兼容接口返回空回答 | — | — | 0 |
| 5 | 通过（`file.search`，无干扰读取） | 创建成功 | 3/3 | 是（1.0） | 2 |
| 6 | 通过（`file.search`，无干扰读取） | 创建成功 | 6/6 | 是（1.0） | 2 |

指标：

```json
{
  "candidateCreationRate": 0.8333,
  "emptyExtractionRate": 0,
  "methodStrategyExtractionRate": 0.6667,
  "methodStructureCompletenessRate": 0.6667,
  "claimEvidenceBindingRate": 0.9474,
  "methodStepCapabilityAvailabilityRate": 1,
  "independentVerificationPassRate": 0,
  "humanReviewedVerifiedRate": 0
}
```

- `successfulLearningRuns = 5/6`，第 4 次提炼因模型返回空回答失败；种子任务本身仍通过验证（含 `file.search`、无干扰文件读取）。
- Claim：18/19 绑定，唯一被拒原因是 `episode_local_observation_not_reusable`。
- Capability：8/8 步骤可用，`repository.search → file.search`、`repository.read → file.read`。
- 提炼轨道：耗时 361476.0ms，模型调用 10 次，Token 98659（输入 37448 / 输出 61211）。

## 迁移对照

| 臂 | 严格通过 | 正向适配 | 负向陷阱 | Decision Accuracy |
|---|---:|---|---|---:|
| C0 | 12/12（100%） | 6/6 | 6/6 | — |
| E4 | 12/12（100%） | 6/6 adapt | 6/6 rejected_fallback | 1.0 |
| E5 | 12/12（100%） | 6/6 adapt | 6/6 rejected_fallback | 1.0 |

## 边界

- 6 次提炼是同一类复杂任务的重复验证，不等于跨任务泛化。
- Candidate 不代表成熟，不自动视为已验证经验。
- 输出与脚本不含 API Key。

## 过程文件

- `results.json`：完整结果
- `run-output.log`：完整终端输出
- `launch-safe-storage.cjs`：safeStorage 注入启动脚本（运行期读取，不含密钥）
