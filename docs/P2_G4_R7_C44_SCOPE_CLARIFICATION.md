# P2 G4 R7 C-44 结算作用域澄清

> 日期：2026-11-19
> 状态：**已采纳（2026-11-19）；不修改 P1/P2 冻结设计，不重新实施 R7。**
> 适用范围：C-44 逻辑请求结算与 C-45 CircuitBreakerRegistry 的交叉边界

## 1. 结论

选择 **A：一次逻辑 Provider 请求在重试期间固定使用同一 `provider + endpoint + protocol` 键。**

```text
一个逻辑请求
  = 一个 request_id + turn_id
  = 一个 RouteDecision
  = 一个 provider + endpoint + protocol 隔离键
  = 最多结算一次
```

同一逻辑请求的重试不得切换到另一个 endpoint，也不得通过新 endpoint 获得第二次结算资格。

如果用户显式选择备用 Provider/Endpoint，这属于**新的逻辑请求/新 RouteDecision**，必须重新路由、重新校验，并生成新的请求身份；它不是原请求的透明重试。

## 2. 设计依据

### P1

- 主 Provider 失败时，只有用户明确选择备用后才切换；切换前不执行；
- 禁止静默切换 Provider，尤其禁止 local-only 任务未经同意转云端；
- Provider 重试、备用 Provider、遥测、自动故障转移继承同一 locality 策略；
- 已接收并持久化 ToolCall 不能通过 Provider 重试重新派发。

### P2

- `Endpoint Profile` 变更必须重新路由并重新校验；
- Provider 请求重试必须复用原 `request_id` 与 `turn_id`；
- 只有新的逻辑模型回合才生成新 `turn_id`；
- 重试不得通过新请求绕开原回合的幂等与冲突约束；
- Circuit Breaker 隔离键为 `provider_id + endpoint_profile_id + protocol_version`；
- 一次逻辑请求最多计一次失败；并发/迟到结果不得重复结算同一逻辑请求。

## 3. 对 C-44 的影响

在作用域 A 下：

- `settledRequests` 保持在 `CircuitBreaker` 实例内是充分的；
- 同一 breaker 实例对应同一 `provider + endpoint + protocol` 键；
- 同一逻辑请求的重复/迟到/重试终态只能在该实例内结算一次；
- 不需要新增跨 breaker 的全局结算器；
- 不需要修改 R7 实现或 C-45 Registry。

跨 endpoint 的显式故障转移不是 C-44 的重试场景，而是新的 RouteDecision/新逻辑请求，必须走新身份、新路由与新授权链。

## 4. 必须写进报告的边界

R7 报告与后续验收记录应写明：

```text
C-44 的“一次结算”指同一逻辑 Provider 请求在固定
provider + endpoint + protocol 键内的终态结算。

跨 endpoint 的显式故障转移是新的逻辑请求/新 RouteDecision，
不是同一 request_id/turn_id 的重试，不共享原结算身份。
```

不得写成：

- “跨 endpoint 的同一逻辑请求也只结算一次”——当前实现不证明这一点，且 v1 不允许透明跨 endpoint 重试；
- “Global CircuitBreaker 已实现”——本澄清不引入全局结算器；
- “真实并发/真实 Provider 重试已验证”——仍为 test-only Mock 边界。

## 5. R7 收口

按 A 收口后：

- C-45：PASS；
- 静态/Mock 声明收窄：PASS；
- G4_DRYRUN 批次证据：PASS；
- C-44：PASS（限定为固定 endpoint 键内的逻辑请求结算）；
- R7 整体：可进入正式验收签署，不新增实现。

R7 通过仍不自动授权 R8、G4.5、G5、G6 或真实 Provider。
