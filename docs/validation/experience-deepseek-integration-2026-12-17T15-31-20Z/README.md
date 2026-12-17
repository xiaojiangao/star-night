# PR #33 第五次真实 DeepSeek 集成测试记录（2026-12-17）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 运行时代码基线：`d9e810c`（含 adaptable WorkPlan 编译门槛修正）
- 模型：`deepseek-flash`
- 凭据：本机 Electron safeStorage 解密后仅注入子进程环境变量，未输出、未写入仓库
- 启动方式：`npx electron docs/validation/experience-deepseek-integration-2026-12-17T13-56-45Z/launch-safe-storage.cjs`

## 运行结果

- tests：2
- pass：1
- fail：1
- exit code：1
- duration：34030.35ms

| 测试 | 结果 | 耗时 |
|---|---|---:|
| `live DeepSeek completes Episode → candidate Experience persistence` | PASS | 9971.19ms |
| `live DeepSeek learns from one settled workflow and promotes only after independent workflow reproduction` | FAIL | 23806.35ms |

## 失败详情

失败位置：`tests/experience-deepseek.integration.test.mjs:230`

- Experience `7017188b-6682-42e8-bed5-97d6b6038398` 保持 `candidate`，未晋级 `verified`。
- 失败检查项：`claims_have_independent_workflow_support = false`。
- 5 条 Claim 中有 4 条有两个 workflow 证据，但以下 `fact` Claim 仅有 1 个 workflow 证据：

```json
{
  "claimId": "e26b744c-f00b-4b41-bc17-11b4634ff874",
  "claimType": "fact",
  "statement": "本次核对过程中已记录的调用仅为 file.search 与 file.read，未观察到写入操作。",
  "evidenceCount": 4,
  "episodeIds": ["2a7338af-edc2-4447-8461-2b3397f306e5"],
  "workflowIds": ["71ab8b9f-4599-47e3-8a27-c4f97a7673ac"],
  "workflowCount": 1,
  "requiredWorkflowCount": 2,
  "missingWorkflowCount": 1
}
```

- `independent_workflow_reproduction = true`（2 independent successful workflows; 2 settled），其余检查均通过。

## 六个重点观察项

| # | 观察项 | 结果 |
|---|---|---|
| 1 | 经验仍晋级 Verified | 未通过：停留在 `candidate` |
| 2 | 不同措辞判定为 adaptable | 未执行到（第二次晋级断言先失败） |
| 3 | WorkPlan 成功编译 | 未执行到 |
| 4 | Capability 动态绑定 | 未执行到 |
| 5 | ToolRuntime 实际执行并通过证据验证 | 未执行到 |
| 6 | 消费阶段 `modelCalls === 0` | 未执行到、未验证 |

## 过程文件

- `live-test-output.log`：完整终端输出与失败栈
- `launch-safe-storage.cjs`：safeStorage 注入启动脚本（运行期读取，不含密钥）
