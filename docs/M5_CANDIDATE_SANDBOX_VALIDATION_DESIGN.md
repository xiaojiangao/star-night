# M5 候选代码沙箱行为验证设计

> 日期：2026-11-20
> 状态：**DESIGN ONLY；未实现、未执行、未授权 Apply**
> 输入：M5 Candidate Diff Generation（PASS / FROZEN）
> 目标：验证候选 Diff 应用到隔离环境后，是否真的通过相关行为测试，同时证明原项目没有变化

## 1. 目标与边界

只验证候选代码行为，不做以下事项：

```text
应用候选 Diff 到真实项目
写入真实项目文件
自动 Apply
修改 EditService / INT-F04
发起真实 Provider 请求
```

候选 Diff 的来源必须是已经通过的候选记录：

```text
proposal.status = reviewed
candidate.status = validated
candidate.checks.candidateDiff.status = pass
candidate.checks.static.status = pass
candidate 版本、diff、base hash 均可追溯
```

## 2. 三种验证必须分开

| 验证类型 | 执行内容 | 能证明什么 |
|---|---|---|
| 当前基线测试 | 当前代码，不应用候选 Diff | 原项目当前测试状态 |
| 候选沙箱测试 | 临时副本中应用候选 Diff，再运行定向/回归测试 | 候选修改后的代码行为 |
| 原项目完整性检查 | 比较执行前后原项目文件哈希 | 原项目未被修改 |

不能把三者合并成一个 PASS，也不能用基线测试结果代替候选行为测试。

## 3. 隔离层级

临时目录不等于安全沙箱。候选代码可能通过测试脚本或子进程访问目录外文件、网络、用户目录。

第一版不直接宣称“完整沙箱”，按层级记录实际隔离能力：

### L0：进程级临时副本

- 独立临时项目副本；
- 独立测试进程；
- `cwd` 指向副本；
- 清理环境变量中的 Provider 凭据；
- 超时限制；
- 明确声明：**不是安全沙箱**。

### L1：Node 权限模型 / 进程限制

在环境支持时启用：

```text
只允许读写临时副本
禁止子进程
禁止 worker（按需）
禁止加载外部原生插件
禁用网络访问（若工具链支持）
```

如果 Node 版本或平台不支持，必须在结果中标记 `isolationLevel: L0`，不能用 L1 语义描述。

### L2：操作系统级隔离

后续独立设计：

```text
Windows Job Object / AppContainer
文件系统白名单
网络出口禁用或监测
CPU / 内存 / 时间配额
```

本轮只设计，不实现 L2，也不宣称已经具备。

## 4. 执行流程

### 4.1 读取候选

- 读取已验证候选版本；
- 校验 proposal、candidate、diff hash、base file hash；
- 拒绝未验证、已过期、哈希不匹配或范围不一致的候选；
- 记录候选来源和证据。

### 4.2 创建隔离副本

- 复制当前项目到临时目录；
- 排除版本库、应用状态、构建产物和缓存；
- 对副本做基线快照；
- 校验副本关键文件哈希与原项目一致；
- 记录副本路径、文件数、快照哈希。

### 4.3 在副本中应用候选 Diff

- 重新校验路径、范围、文件数量和 base hash；
- 只允许修改提案范围内文件；
- 在副本中应用 unified diff；
- 使用临时文件 + rename，保证副本内原子替换；
- 任何失败都停止，不留半应用状态；
- 原项目目录不参与写入。

### 4.4 执行候选验证

- 运行候选相关的定向行为测试；
- 运行必要的回归测试；
- 运行静态检查和架构检查；
- 运行超时、资源限制；
- 记录每条测试的结果和失败日志；
- 不自动修复失败，不自动生成新候选。

### 4.5 清理与完整性检查

- 停止测试进程树；
- 删除临时副本；
- 记录清理结果；
- 比较原项目执行前后哈希；
- 原项目有任何变化判失败。

## 5. 本轮候选的定向行为测试设计

候选目标：

```text
src/core/tool-gateway.js
调整审批创建身份/设备绑定与审批消费原子性
```

行为测试矩阵：

| 编号 | 场景 | 预期 |
|---|---|---|
| SBOX-TOOL-01 | 正确 identity/device 创建并批准审批 | 成功，审批状态正确 |
| SBOX-TOOL-02 | 不匹配 identity 批准 | 拒绝 |
| SBOX-TOOL-03 | 不匹配 device 批准 | 拒绝 |
| SBOX-TOOL-04 | 同一审批重复消费 | 第二次拒绝 |
| SBOX-TOOL-05 | 并发消费同一审批 | 只有一个成功 |
| SBOX-TOOL-06 | 过期审批消费 | 拒绝 |
| SBOX-TOOL-07 | 已撤销/状态不正确审批 | 拒绝 |
| SBOX-TOOL-08 | 原有合法审批流程回归 | 保持成功 |

这些测试必须针对候选副本执行，不能把模型提出的修改直接当成正确实现。

## 6. 结果记录

建议结果结构：

```json
{
  "status": "PASS | FAIL | INCOMPLETE | BLOCKED",
  "candidateId": "",
  "candidateVersion": 1,
  "diffHash": "",
  "baseFileHash": "",
  "sandbox": {
    "isolationLevel": "L0 | L1 | L2",
    "copyCreated": true,
    "copyBaselineMatches": true,
    "copyCleanup": "pass | fail"
  },
  "apply": {
    "status": "pass | fail",
    "files": [],
    "error": null
  },
  "targetedTests": {
    "status": "pass | fail | not_run",
    "cases": []
  },
  "regressionTests": {
    "status": "pass | fail | not_run"
  },
  "staticChecks": {
    "status": "pass | fail | not_run"
  },
  "originalIntegrity": {
    "beforeHash": "",
    "afterHash": "",
    "unchanged": true
  },
  "limitations": []
}
```

## 7. 退出条件

只有同时满足以下条件才可判 `PASS`：

1. 候选已验证且哈希、版本、范围可追溯；
2. 临时副本基线与原项目一致；
3. 候选 Diff 只应用在副本中；
4. 定向行为测试全部通过；
5. 约定回归测试通过；
6. 静态检查通过；
7. 原项目文件哈希未变化；
8. 副本清理成功；
9. 实际隔离层级和限制被如实记录。

没有候选代码行为测试结果时，只能判 `INCOMPLETE`，不能用基线测试结果替代。

## 8. 明确禁止

```text
不应用到真实项目
不写入原项目
不自动 Apply
不自动重试或生成新候选
不修改 EditService / INT-F04
不发起真实 Provider 请求
不把 L0 临时副本描述为完整安全沙箱
```

## 9. 实施顺序

```text
S0 设计评审（本文件）
S1 实现 L0 副本 + 安全应用 + 定向测试
S2 增加 L1 进程/文件系统限制
S3 独立设计 L2 OS 级隔离
```

每一级都必须保留失败记录，不能用“测试没跑”冒充“行为正确”。
