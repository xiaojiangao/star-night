# Experience 迁移实验（C0 / E1 / E2，2026-12-17）

## 运行基线

- 分支：`feat/experience-transfer-validation`（独立实验分支，未修改 PR #33）
- 实际运行提交：`d4a5c89753abcad8cf4d28ac974be990d4666d24`（`d4a5c89`）
- 运行时代码基线继承 PR #33 `097c862`，实验脚本/Harness/测试在 `71ad334` 与 `d4a5c89` 提交
- fixture：`deepseek-experience-transfer-v1`
- repeats：3
- 任务类别：3 类，每类 3 个手臂 C0/E1/E2，共 27 条测量记录
- provider：`deepseek`；请求模型与实际服务模型均为 `deepseek-flash`
- 原始结果：`results.json`

## 过程文件

- `src/core/experience-transfer-benchmark.js`：三臂 benchmark harness、轮换执行顺序、按类别汇总与失败归因记录
- `scripts/experience-transfer-deepseek-benchmark.mjs`：源 Experience seed、C0/E1/E2 runner、三类任务夹具与独立验证器、迁移适配器
- `tests/experience-transfer-benchmark.test.mjs`：三臂轮换、失败归因与类别汇总测试
- 源 Experience seed 证据与 Experience ID 见 `results.json` 的 `seedEvidence` 与 `sourceExperience`

## 总体结果

| 实验组 | 严格通过 | 失败类型 | 中位耗时 | 平均 Tokens | 平均模型调用 | 平均工具调用 |
|---|---:|---|---:|---:|---:|---:|
| C0 | 9/9 (100%) | 无 | 3853.552ms | 7851.56 | 3.22 | 5.89 |
| E1 | 0/9 (0%) | `not_read`: 6，`negative_transfer_contamination`: 3 | 23.625ms | 0 | 0 | 2.0 |
| E2 | 8/9 (88.9%) | `answer_hallucination`: 1 | 39.167ms | 7116.67 | 1.67 | 5.56 |

## 各类别结果

| 类别 | C0 | E1 | E2 |
|---|---:|---:|---:|
| 同类变体 `same_kind_variant` | 3/3 | 0/3（`not_read` ×3） | 3/3（`adapted` ×3） |
| 跨场景迁移 `cross_scenario_transfer` | 3/3 | 0/3（`not_read` ×3） | 3/3（`adapted` ×3） |
| 负迁移陷阱 `negative_transfer_trap` | 3/3 | 0/3（`negative_transfer_contamination` ×3） | 2/3（`rejected_fallback` ×3，1 次回退答案失败） |

### 观察

- **同类变体**：E1 重放源经验旧路径，3 次均 `not_read`；E2 识别 `step_count: 2->3` 并重绑路径，3/3 零模型调用通过。
- **跨场景迁移**：E1 不适用于 `file.search`+`file.read` 的符号审计任务；E2 识别 `file.read -> file.read+file.search` 与步骤数变化，3/3 零模型调用通过。
- **负迁移陷阱**：E1 3/3 输出旧 `STARNIGHT-SOURCE-*-VERIFIED` 标记，判为 `negative_transfer_contamination`；E2 3/3 正确拒绝经验并回退普通 Agent，但回退 Agent 有 1 次最终答案缺少要求路径/标记（`answer_hallucination`）。
- 源 Experience 由真实 DeepSeek seed 产生并独立验证：seed 3 次模型调用、6 次工具调用、8212 Tokens。

## 边界

- E2 是实验专用的确定性迁移适配器（冲突条件检测 + 当前 `taskContext` 重绑），不是生产 Runtime 自动迁移实现。
- 负迁移陷阱表明“正确拒绝旧经验”不等于回退后的普通 Agent 必然答对；最终答案质量仍受模型能力影响。
- 未修改 PR #33，未合并。
