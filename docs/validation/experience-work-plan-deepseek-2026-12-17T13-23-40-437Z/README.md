# WorkPlan 证据验证修正后 DeepSeek 3 次重复基准（2026-12-17）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 运行时代码基线：`4eb7a8d49e6931b94ddfb0a08cbdd1bdc9b91987`（`4eb7a8d`）
- fixture：`deepseek-curated-workplan-readonly-v2`（与上一轮 `2026-12-17T12-34-51-551Z` 完全一致）
- 任务集：同一任务集与 D1–D5 难度设置（10 个 case）
- runId：`work-plan-1797513820436`
- repeats：3
- 执行顺序：`alternating_per_case_repeat`
- 规模：2 个任务家族 × D1–D5 × C0/E1 × 3 次重复 = **60 条测量记录**；另有 10 次真实 DeepSeek C0 种子运行
- provider：`deepseek`；请求模型与实际服务模型均为 `deepseek-flash`
- 本轮首次启动即完整跑通，无中止尝试、无失败重试

## 运行过程文件

- `results.json`：基准完整结果与证据
- `run-output.log`：成功运行输出
- `verifier-test-output.log`：新增验证测试输出
- `launch-safe-storage.cjs`：本机 Electron safeStorage 凭据注入启动脚本（运行期读取，不含密钥）

## 新增验证测试

```text
npm run test:experience-work-plan-verifier
tests 5 / pass 5 / fail 0
```

## 总结果

| 指标 | C0_FULL_AGENT | E1_EXPERIENCE_RUNTIME |
|---|---:|---:|
| 严格通过 | **30/30 (100%)** | **30/30 (100%)** |
| 失败类型 | 无 | 无 |
| 中位耗时 | 7441.57ms | 37.39ms |
| 总耗时 | 236170.8ms | 1243.5ms |
| 平均 Tokens | 31269.0（输入 29484.3 + 输出 1784.7） | 0 |
| 总 Tokens | 938069 | 0 |
| 平均模型调用 | 4.70 | 0 |
| 平均工具调用 | 8.67 | 3.5 |
| 重试 | 0 | 0 |
| 计划使用率 | 0% | 100% |
| Experience 使用 | 0/30 | 30/30（覆盖 10 个 Verified Experience） |

种子阶段：46 次模型调用、86 次工具调用、369568 Tokens、0 次重试；10 个种子任务全部通过独立验证。

## 分难度结果

| 难度 | C0 通过 | E1 通过 | C0 平均 Tokens | C0 耗时中位数 | E1 耗时中位数 | Token 节省 | 耗时节省 |
|---|---:|---:|---:|---:|---:|---:|---:|
| D1 | 6/6 | 6/6 | 16494.3 | 6726.46ms | 24.45ms | 16494.3 | 6702.01ms |
| D2 | 6/6 | 6/6 | 27201.0 | 6923.04ms | 32.69ms | 27201.0 | 6890.35ms |
| D3 | 6/6 | 6/6 | 27292.7 | 6676.82ms | 39.80ms | 27292.7 | 6637.02ms |
| D4 | 6/6 | 6/6 | 44249.5 | 8687.50ms | 50.31ms | 44249.5 | 8637.19ms |
| D5 | 6/6 | 6/6 | 41107.3 | 9951.29ms | 59.18ms | 41107.3 | 9892.10ms |

难度收益斜率：Token 节省 `+6627.45 / 难度级`，输入 Token 节省 `+6387.23 / 难度级`，输出 Token 节省 `+240.22 / 难度级`，耗时节省 `+812.70ms / 难度级`，模型调用节省 `+0.15 / 难度级`，工具调用节省 `-0.18 / 难度级`。`savingsGrowWithDifficulty = true`。

说明：受 C0 运行波动影响，本轮 Token 节省在 D3、D5 并非严格逐级递增，工具调用节省斜率仍略为负；总体 Token 与耗时收益明确。

## 分任务族结果

| 家族 | 臂 | 严格通过 | 失败类型 | 中位耗时 | 平均 Tokens | 平均工具调用 |
|---|---|---:|---|---:|---:|---:|
| `multi-file-evidence-read` | C0 | 15/15 | 无 | 7326.65ms | 38067.3 | 9.07 |
| `multi-file-evidence-read` | E1 | 15/15 | 无 | 25.58ms | 0 | 3.0 |
| `code-symbol-audit` | C0 | 15/15 | 无 | 7556.48ms | 24470.7 | 8.27 |
| `code-symbol-audit` | E1 | 15/15 | 无 | 53.86ms | 0 | 4.0 |

## 上一轮失败与验证修正对比

- 上一轮（`36ec56c`）两次种子中止均发生在 D4：`work-plan-d4` 的 `item-01.md`、`symbol-audit-d4` 的 `flag-01.js`，均为 `incomplete_read` 且答案含正确 marker。
- 本轮 `work-plan-d4` 与 `symbol-audit-d4` 种子均一次通过独立验证，D4 种子失败消失。
- 上一轮测量阶段 C0 唯一失败为 `symbol-audit-d5` repeat 3 的 `src/flags/d5/flag-01.js`，哈希 `sha256:b3dc387f…bcdcfd1`，最后读取缺 marker 但答案含 marker。
- 本轮 `symbol-audit-d5` C0 3/3 通过；`flag-01.js` 哈希与上一轮一致，repeat 1 两次读取共享同一哈希并保留 2 个调用 ID。
- 新共享验证器 `src/core/experience-work-plan-verifier.js` 保留同一文件版本的历史完整读取，不再被后续局部重读覆盖。
- 边界：上一轮 `results.json` 未保存每次读取的完整文本，无法逐字重放旧失败；但失败签名、哈希与最终答案均与修正目标一致。

## 多次读取证据核验

- 全部 180 条 evidence 条目均满足：`readSucceeded = true`、`readContainsRequiredTerms = true`、`contentHashConsistent = true`、`contentHash` 非空、`toolCallIds` 非空。
- 共 12 条多次读取条目（均为 C0，`readCount = 2`）：每条的 `contentHashes` 仅 1 个值，保留 2 个调用 ID，且均包含目标 marker。
- 60/60 条测量记录的 `evidenceRefs` 与所有 `toolCallIds` 集合完全一致。
- E1 30/30 条记录均 `planUsed = true`、`experienceIdsUsed` 非空、`modelCalls = 0`、`evidenceRefs` 非空。

## 验收门

```json
{
  "qualityGatePassed": true,
  "difficultyBenefitsGrow": true,
  "efficiencyImproved": true
}
```

## 边界与注意事项

- 本轮未修改运行时代码；任务集、难度设置与上一轮相同。
- 未验证自动 Experience 提取质量；种子 Experience 由真实 DeepSeek C0 运行整理并独立验证产生。
- 工具调用节省斜率（`-0.18`）仍为负，不能宣称工具调用节省随难度单调增长。
- 实验为受控只读基准，不代表写操作、网络操作或跨项目迁移表现。
