# PR #33 真实 DeepSeek 集成测试运行记录（2026-12-17）

## 运行基线

- 分支：`feat/experience-driven-runtime-v1-integrated`
- 运行时代码基线：`c1212830dd755f23d5b089abbfb57d4ec70926d0`（`c121283`，PR #33 head）
- 模型：`deepseek-flash`
- 凭据：本机 Electron safeStorage 解密后仅注入子进程环境变量，未输出、未写入仓库
- 命令：

```powershell
$env:STARNIGHT_RUN_LIVE_DEEPSEEK_TESTS="1"
$env:STARTNIGHT_DEEPSEEK_MODEL="deepseek-flash"

node --no-warnings --test tests/experience-deepseek.integration.test.mjs
```

## 运行结果

- tests：2
- pass：1
- fail：1
- exit code：1
- duration：14479.44ms

| 测试 | 结果 | 耗时 |
|---|---|---:|
| `live DeepSeek completes Episode → candidate Experience persistence` | PASS | 4537.42ms |
| `live DeepSeek learns from one settled workflow and promotes only after independent workflow reproduction` | FAIL | 9648.13ms |

## 失败详情

断层位置：`tests/experience-deepseek.integration.test.mjs:182`

```text
AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:

+ actual - expected

+ 'episode_retained'
- 'candidate_created'
```

说明：
- 根据 `src/core/experience-learning-runner.js`，`episode_retained` 表示 `learning.learnWorkflow()` 返回 `status: 'not_candidate'`。
- 根据 `src/core/experience-learning.js`，该状态对应 `reusableSignal = false`（`reason: 'no_reusable_signal'`），即首次自动提炼结果未满足结构化策略步骤/可复用信号门槛。
- 测试在首次学习断言处停止，因此后续以下检查本次未执行到、未验证：
  - 自动经验是否包含可用 Runtime 匹配规则；
  - 第三个任务能否检索到该 Experience；
  - 策略步骤能否全部动态绑定授权 Capability；
  - 是否通过真实 ToolRuntime 执行；
  - 是否通过独立验证；
  - 消费阶段模型调用是否为 0。
- 失败边界：前两个学习工作流的 Episode 和工具证据仍由测试 fixture 构造；DeepSeek 提炼与跨工作流合并/晋级是真实调用；第三个消费任务被设计为走真实生产 Runtime，但本次因前序断言失败未到达。

## 过程文件

- `live-test-output.log`：本次完整测试输出（含失败栈）
- `launch-safe-storage.cjs`：本机 safeStorage 凭据注入启动脚本（运行期读取，不含密钥）

## 备注

- 测试输出中不含 API Key。
- 本次未修改生产代码或测试代码。
