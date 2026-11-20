# M5 Candidate Diff Generation — 阶段冻结记录

> 日期：2026-11-20
> 阶段：M5 Candidate Diff Generation
> 状态：**PASS / FROZEN**
> 收口提交：`9c01807`
> 复审方式：基于执行报告、测试结果与证据哈希的阶段验收；非独立运行结论

## 1. 阶段结论

候选 Diff 生成能力达到第一阶段验收标准，冻结生成协议，不再扩展。

```text
Fixture generation:            PASS
Real DeepSeek generation:      PASS（1 次成功真实请求）
Search/Replace validation:     PASS
Unified diff construction:     PASS
Scope validation:              PASS
Static validation:             PASS
Baseline test isolation:       PASS

Candidate behavior validation: NOT EXECUTED
Apply:                         NOT IMPLEMENTED
Project write:                 NOT AUTHORIZED
```

## 2. 真实请求摘要

```text
provider: deepseek
model: deepseek-chat
requestCount: 1
maxRetries: 0
HTTP: 200
target: src/core/tool-gateway.js
protocol: search-replace
edits: 2
system diff: +12 / -2, 2 hunks
candidate status: validated
```

验证结果：

```text
candidateDiff:  pass
static syntax:  pass
baselineTest:   pass（temp_copy，copy/cleanup pass，projectUnchanged true）
behavior:       not_run
projectWrite:   none
```

目标文件 SHA-256：

```text
before: 91633010e6cccbfe0a757f6026c1533122c58933b6c8bbba0511d0234db34e4e
after:  91633010e6cccbfe0a757f6026c1533122c58933b6c8bbba0511d0234db34e4e
```

## 3. 测试基线

```text
tests/candidate-diff.test.mjs        13/13 PASS
tests/search-replace-diff.test.mjs    5/5 PASS
npm test                              668/668 PASS
npm run test:docs                      21/21 PASS
npm run arch:lint                      PASS
npm run build:renderer                 PASS
```

## 4. 证据

```text
C:\p2-evidence\m5_candidate_diff_real\2026-11-20T03-52-01-183Z\
  M5_CANDIDATE_DIFF_REAL.json
  M5_CANDIDATE_DIFF_REAL_NOTES.md
  prompt.txt
  response.txt
```

证据哈希：

```text
6b69a5c113ad3e15e03ef2216b4434197f62ccd4ed729f45802e44280e2ccac2  M5_CANDIDATE_DIFF_REAL.json
e8bb81deb36d0f45d050b6966a846ff3d63d84af47865599c59003cee31eef09  prompt.txt
93290036a316920265f543a10438af6429acf15a6ef018692a8a15c3c84180c3  response.txt
```

本机真实配置仍为 v1 AES，真实请求只在内存中只读解密；未迁移、未写入配置。

## 5. 冻结边界

冻结的是“候选 Diff 生成与静态验证”能力：

- 测试 Provider / fixture；
- 真实 DeepSeek Search/Replace 生成；
- 系统端 unified diff 构造；
- 文件范围、哈希和操作重叠检查；
- 静态检查；
- 隔离临时副本基线测试；
- 候选版本记录和 UI 展示。

不包含：

- 候选代码行为验证；
- 候选 Diff 应用到真实项目；
- 自动 Apply；
- 真实项目文件写入；
- EditService / INT-F04 修改。

## 6. 后续

下一阶段为 **候选代码沙箱行为验证设计**，见：

```text
docs/M5_CANDIDATE_SANDBOX_VALIDATION_DESIGN.md
```

该阶段只设计，不自动授权 Apply 或真实文件写入。
