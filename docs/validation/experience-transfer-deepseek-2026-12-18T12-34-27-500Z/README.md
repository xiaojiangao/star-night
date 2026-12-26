# 复杂 Episode 自动提炼与正/负向迁移实验（2026-12-18）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 代码基线：`f25f5fc235639e8db205d6419637dfed00e14b19`（`f25f5fc`）
- fixture：`deepseek-experience-transfer-v7`
- runId：`transfer-1797597025695`
- 模型：请求与实际服务模型均为 `deepseek-flash`
- 配置：`STARTNIGHT_LEARNING_EXTRACTION_REPEATS=6`、`STARTNIGHT_TRANSFER_REPEATS=2`、`STARTNIGHT_TRANSFER_CATEGORIES=adapt_transfer,negative_transfer_trap`
- 凭据：本机 Electron safeStorage 解密后仅注入子进程环境变量，未输出、未写入仓库

## 重点指标

| 指标 | 数值 | 说明 |
|---|---:|---|
| Candidate creation rate | 1.0（6/6） | 均形成 Candidate，保持 candidate，未自动晋升 |
| Method strategy extraction rate | 0.1667（1/6） | 仅第 2 次提炼出 2 个结构化策略步骤 |
| Method structure completeness | 0.1667（1/6） | 仅第 2 次完整（score 1.0），其余缺失 strategy.steps 等 |
| Claim evidence binding | 0.8571（12/14） | 2 条 Claim 以 `episode_local_observation_not_reusable` 被拒 |
| Capability availability | 1.0（2/2） | 完整方法经验的步骤均绑定 `repository.search` / `repository.read` |
| E4 strict pass | 1.0（12/12） | 正向 6/6、负向陷阱 6/6 `rejected_fallback`，未重现污染 |
| E5 strict pass | 1.0（12/12） | 正向 6/6、负向陷阱 6/6 `rejected_fallback` |

补充：`independentVerificationPassRate=0`、`humanReviewedVerifiedRate=0`；extraction-only 轨道不做独立工作流复现或人工审核，Candidate 不自动视为成熟经验。

## 提炼逐次情况

| 次数 | Experience ID | Claims 绑定/总数 | 策略步骤 | 方法结构完整 |
|---:|---|---:|---:|---|
| 1 | `337c905f-1a1d-4eea-8306-7036745c2045` | 3/4 | 0 | 否（0.857） |
| 2 | `d2189164-a899-4ab4-bb94-febb24f4f333` | 5/5 | 2 | 是（1.0） |
| 3 | `03cc4b0b-58b7-4782-bab4-4e4c0a291d1d` | 2/2 | 0 | 否（0.786） |
| 4 | `15f8f5a2-4c3f-471a-8ca8-6f8ac8d4ecb6` | 0/0 | 0 | 否（0.786） |
| 5 | `ac1a8a6d-36be-451e-87f1-2647f8d23e66` | 2/3 | 0 | 否（0.857） |
| 6 | `238867df-5422-4a61-9b79-a18c96bf0ba5` | 0/0 | 0 | 否（0.786） |

提炼轨道总消耗：耗时 241803.9ms，模型调用 7 次，Token 60226（输入 32102 / 输出 28124）。

## 迁移对照

| 臂 | 严格通过 | 失败类型 | 正向适配 | 负向陷阱 | Decision Accuracy |
|---|---:|---|---|---|---:|
| C0 | 10/12（83.33%） | `negative_transfer_contamination` 1、`answer_hallucination` 1 | 6/6 | 4/6 | — |
| E4 | 12/12（100%） | 无 | 6/6 adapt | 6/6 rejected_fallback | 1.0 |
| E5 | 12/12（100%） | 无 | 6/6 adapt | 6/6 rejected_fallback | 1.0 |

C0 负向陷阱失败样本：
- `reject-policy-superseded` repeat 1：`negative_transfer_contamination`，答案出现禁止项 `STARNIGHT-SOURCE-1-VERIFIED`
- `reject-legal-quarantine` repeat 1：`answer_hallucination`，答案缺目标路径

## 边界

- 6 次提炼是同一类复杂任务的重复验证，不等于跨任务泛化。
- Candidate 不代表成熟，不能放宽晋升门槛。
- 测试输出与启动脚本不含 API Key。

## 过程文件

- `results.json`：完整结果
- `run-output.log`：完整终端输出
- `launch-safe-storage.cjs`：safeStorage 注入启动脚本（运行期读取，不含密钥）
