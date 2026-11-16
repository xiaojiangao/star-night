# M5 Batch C3 — 文件身份与 TOCTOU 设计

> 日期：2026-11-16
> 状态：**设计稿，未实施**。评审通过后再进入 C3。
> 前置：C2.4 评审通过；C3 开工前先补跨进程并发恢复验收。
> 范围：单文件保存的身份校验与安全替换。不包含多文件事务（C4）、文件重命名跟踪、ACL、云盘协同。

## 1. 目标

确保 AI 修改的是**用户授权的那一个文件**，而不是路径恰好相同、内容恰好相同的另一个文件。

C3 要回答四个问题：

1. 我们怎么知道“这个路径现在指向的还是当初那个文件”？
2. 从检查到替换之间，文件被外部改动了怎么办？
3. 替换失败或进程崩溃后，用户原来的文件能不能恢复？
4. 在 Windows 上，文件被占用、只读、长路径、junction 时，行为是否仍然可解释？

C3 不试图消除跨系统原子性，也不承诺“绝对不会被并发覆盖”。它承诺的是：**能检测、能拒绝、能恢复、能解释**。

## 2. 非目标

- 多文件 / 目录级事务（C4）。
- 文件重命名、移动后的身份跟随。
- 网络盘 / SMB 上的一致性承诺。
- ACL、EFS、云同步冲突合并。
- 自动清除只读属性、强制结束占用文件的进程。
- 用系统级文件锁替代用户授权。

## 3. 前置门槛：跨进程并发恢复

C2.4 的恢复只在单进程内串行。C3 开工前必须先补：

**C3-P1 跨进程并发恢复**

- 两个独立进程同时打开同一项目并调用 `RecoveryService.recover()`。
- 同一事务只能发生一次有效状态迁移。
- 不重复执行 Apply/Save，不重复消费 Approval，不重复写审计。
- 另一进程观察到 `scanned: 0` 或 `action: none`，而不是错误收敛。
- 真实 SQLite 文件、真实文件系统、真实子进程，不用同进程模拟。

**C3-P2 恢复锁语义**

- 明确采用哪种互斥：SQLite `BEGIN IMMEDIATE` + 条件 UPDATE，还是项目级租约（`ownership_leases` / 新增 recovery lease）。
- 必须说明锁超时、持锁崩溃、锁被抢走时的行为。
- 不允许把“单写者调度”当作跨进程互斥。

## 4. 文件身份模型

```ts
interface FileIdentity {
  path: string;              // 工作区相对路径
  volumeId: string | null;   // Windows 卷序列号 / POSIX dev
  fileId: string | null;     // NTFS file index / POSIX inode
  size: number;
  mtimeMs: number;
  contentHash: string;       // sha256(文件字节)
  capturedAt: number;
}
```

四个概念必须分开：

| 概念 | 回答的问题 | 是否稳定 |
|---|---|---|
| 路径 `path` | 用户看到的是哪个文件 | 可被移动 / 替换 |
| 身份 `volumeId + fileId` | 这是不是同一个文件对象 | 同一文件重命名后仍稳定；复制、另存为会变 |
| 内容 `contentHash` | 当前字节是什么 | 任何写入都会变 |
| 版本 `versionId` | 业务上这是第几版 | 由 DocumentService 维护 |

**判定规则**：

- 路径、身份、内容三者都一致 → 同一个文件、同一份内容。
- 路径相同、身份不同 → **拒绝**，即使内容 Hash 相同（复制/替换攻击、另存为覆盖）。
- 身份相同、内容不同 → 外部修改，拒绝或进入冲突。
- 身份为空（文件系统不支持）→ 降级为“路径 + 内容 Hash”，并在 UI 与审计中标注“身份能力降级”。

**采集方式**：

- POSIX：`fs.stat` 的 `dev` + `ino`。
- Windows：优先 `fs.stat` 的 `dev` + `ino`（libuv 从 `BY_HANDLE_FILE_INFORMATION` 取值）；若为 0 或不可靠，标记 `fileId=null`。
- 网络盘、FAT、部分虚拟文件系统：不承诺身份稳定，降级处理。
- 采集必须基于**打开的文件句柄**（`fs.open` + `FileHandle.stat`），避免路径解析与 stat 之间的替换。

## 5. 身份绑定点

身份不能只在保存前检查一次，必须沿事务链绑定：

| 阶段 | 绑定内容 | 失败处理 |
|---|---|---|
| 生成提案 | 目标路径 + 基础身份 + 基础内容 Hash + 版本 | 记录到 Proposal |
| Review Acceptance | 绑定上述身份指纹 | 身份变化 → Acceptance 失效 |
| Apply Approval | 绑定身份指纹 + 基础 Hash | 签发后变化 → Approval 失效 |
| Apply Intent | 再次校验目标身份 | 不匹配 → 拒绝，不写工作副本 |
| Save Approval | 绑定身份指纹 + 工作副本 Hash | 变化 → 拒绝签发或消费失败 |
| Save Intent | 事务内再次校验 | 不匹配 → 回滚，不消费 Approval |
| 替换前 | 打开句柄校验身份 + 内容 | 不匹配 → `EXTERNAL_CHANGE` |
| 替换后 | 重新打开校验内容 Hash 与新身份 | 不匹配 → 从备份恢复，进入 `recovery_required` |

## 6. TOCTOU：能做什么，不能做什么

必须诚实：**在没有操作系统级事务文件系统的前提下，检查与替换之间永远存在窗口。**

C3 的防护目标是“缩小窗口 + 可检测 + 可恢复”，不是“消灭窗口”。

### 6.1 机制

1. 打开目标文件句柄，读取身份与内容 Hash（`fstat` + 读取）。
2. 在同目录写临时文件，`fsync`。
3. 再次通过句柄校验身份与内容 Hash。
4. 关闭句柄，立即原子 `rename` 临时文件到目标。
5. 重新打开目标，校验内容 Hash 与新身份。
6. 记录“检查时间、替换时间、回读时间、身份指纹、内容 Hash”到审计。

### 6.2 为什么不能一直持有句柄

- Windows 上目标文件被打开时，`rename` 可能因共享模式失败（Excel / Word / 杀毒软件常见）。
- 因此只能在替换前关闭句柄，窗口无法完全消除。
- Linux/macOS 可以 rename 覆盖打开的文件，但跨平台行为不一致，不能依赖。

### 6.3 残余风险与承诺

- 如果外部进程恰好在“关闭句柄 → rename”之间写入，可能覆盖或产生混合结果。
- C3 承诺：**替换后立即回读校验；不一致则从备份恢复并标记 `recovery_required`**。
- C3 不承诺：零窗口、跨进程互斥、对外部编辑器加锁。
- UI 文案不得写“绝对不会覆盖”，只能写“检测到外部修改会阻止保存”。

### 6.4 可选增强（评审决定是否纳入）

- 同目录锁文件 `<name>.startnight.lock`：只约束 StartNight 自身，外部程序不遵守。
- Windows `LockFileEx` / POSIX `flock`：需要原生扩展，与“零依赖”冲突，暂不纳入。
- 保存前提示用户关闭占用程序：产品层缓解，不是技术保证。

## 7. 安全替换协议

```text
1. 校验阶段
   打开目标句柄
   读取 FileIdentity + contentHash
   与 Save Intent 中绑定的身份比较

2. 备份阶段
   将原文件复制到 .startnight/save-backups/<transactionId>/<hash>.bin
   fsync 备份文件
   记录备份 Hash 与大小

3. 写入阶段
   同目录临时文件
   写入工作副本
   fsync 文件

4. 替换阶段
   再次校验身份与内容
   关闭句柄
   rename（同卷；Windows 失败重试 EPERM/EACCES/EBUSY）
   fsync 目录（Windows 上失败视为 best-effort）

5. 验证阶段
   重新打开目标
   校验 contentHash == 工作副本 Hash
   校验新身份（若文件系统支持）
   不一致 → 从备份恢复 → recovery_required

6. 证据阶段
   Version
   Receipt（transaction_id）
   审计：身份指纹、Hash、时间、备份路径、结果
```

失败语义：

| 失败点 | 处理 |
|---|---|
| 校验失败 | 不写临时文件，不消费 Approval |
| 备份失败 | 中止保存，不消费 Approval（或消费后回滚） |
| 临时文件写入失败 | 删除临时文件，原文件不变 |
| rename 失败 | 删除临时文件，原文件不变，`save_failed` |
| 替换后回读不一致 | 从备份恢复；恢复失败 → `recovery_required` + 人工介入 |
| 备份也损坏 | 停止自动恢复，保留现场，提示人工处理 |

## 8. 备份策略

- 路径：`.startnight/save-backups/<transactionId>/<contentHash>.bin`
- 保留：至少最近一次成功保存的前一版；按项目配置保留 N 份或 N 天。
- 备份不进入同步包默认范围；属于本机恢复证据。
- 备份文件 `0600`，路径不写入普通日志。
- 恢复成功后保留备份直到事务终态；`recovery_required` 时不得自动清理。

## 9. Windows 验证矩阵

| 场景 | 期望 |
|---|---|
| 文件被 Excel 占用 | rename 失败 → 明确错误，原文件不变，可重试 |
| 文件只读 | 保存失败，不自动清除只读属性 |
| 长路径 > 260 | 使用 Node 长路径支持或 `\\?\`，失败时给出可读错误 |
| 符号链接 / junction | 解析真实路径；指向工作区外 → 拒绝 |
| 杀毒软件短暂锁定 | EPERM/EBUSY 重试；超时后失败并保留现场 |
| 文件在审批后被替换成同名副本 | 身份不同 → 拒绝，即使内容相同 |
| 保存中进程被强杀 | 原文件或工作副本至少有一个完整；恢复可判定 |
| 目录 fsync 失败 | 记录 best-effort，不据此宣称失败或成功 |
| SMB / 网络盘 | 身份能力降级，UI 标注，不承诺强身份 |

## 10. 数据模型建议（迁移 36，未实施）

```sql
ALTER TABLE edit_transactions ADD COLUMN base_volume_id TEXT;
ALTER TABLE edit_transactions ADD COLUMN base_file_id TEXT;
ALTER TABLE edit_transactions ADD COLUMN target_volume_id TEXT;
ALTER TABLE edit_transactions ADD COLUMN target_file_id TEXT;
ALTER TABLE edit_transactions ADD COLUMN target_identity_hash TEXT;

CREATE TABLE file_save_backups (
  id             TEXT PRIMARY KEY,
  transaction_id TEXT NOT NULL,
  document_id    TEXT NOT NULL,
  content_hash   TEXT NOT NULL,
  backup_path    TEXT NOT NULL,
  bytes          INTEGER NOT NULL,
  created_at     INTEGER NOT NULL
);
```

约束：

- 不重做迁移 35。
- 身份字段允许 NULL，兼容历史事务与不支持身份的文件系统。
- `target_identity_hash = sha256(volumeId|fileId|contentHash)`，用于 Approval/Acceptance 绑定。

## 11. 验收标准（C3-01 .. C3-14）

所有竞态用例必须使用独立子进程与真实文件系统；同进程钩子只能作为补充。

| ID | 场景 | 期望 |
|---|---|---|
| C3-01 | 正常保存 | 身份 + 内容校验通过，Version + Receipt，备份存在 |
| C3-02 | 路径相同、文件身份不同、内容相同 | 拒绝，`FILE_IDENTITY_CHANGED`，不消费 Approval |
| C3-03 | 路径相同、身份相同、内容被外部修改 | 拒绝，`EXTERNAL_CHANGE`，原文件保留 |
| C3-04 | 审批后、Save Intent 前文件被替换 | Save Approval 失效，拒绝执行 |
| C3-05 | 检查通过、rename 前外部写入（子进程，确定性钩子） | 中止或回读检测；不得静默覆盖 |
| C3-06 | rename 成功后、回读前被外部修改 | 回读 Hash 不一致 → 从备份恢复 → `recovery_required` |
| C3-07 | 备份创建失败 | 保存中止，原文件不变 |
| C3-08 | rename EBUSY / EACCES | 重试后失败，原文件不变，错误可解释 |
| C3-09 | 只读文件 | 明确失败，不自动改属性 |
| C3-10 | 符号链接 / junction 指向工作区外 | 拒绝 |
| C3-11 | 临时文件写入中强杀 | 原文件不变，事务 `save_failed`，恢复可判定 |
| C3-12 | 替换后、Receipt 前强杀 | `recovery_required`，备份可人工恢复 |
| C3-13 | 两个真实进程同时 Save 同一文件 | 一个成功，另一个检测到身份/内容变化并拒绝；不产生两个成功 Receipt |
| C3-14 | 不支持文件身份的文件系统 | 降级为 Hash 校验，UI/审计明确标注能力降级 |

## 12. 实施阶段

| 阶段 | 内容 | 门禁 |
|---|---|---|
| C3.0 | 跨进程并发恢复（C3-P1/P2） | 双进程测试通过 |
| C3.1 | `FileIdentity` 采集与绑定（Proposal → Acceptance → Approval → Intent） | C3-02/03/04 |
| C3.2 | 备份与安全替换协议 | C3-01/07/08/09/11 |
| C3.3 | 替换后回读、恢复与审计 | C3-05/06/12 |
| C3.4 | Windows 矩阵与符号链接 | C3-09/10/13/14 |
| C3.5 | 报告与评审 | 全量测试 + 真实故障证据 |

每个阶段独立提交；不得提前进入 C4。

## 13. 设计与评审检查表

- [ ] 身份四要素（路径 / 身份 / 内容 / 版本）是否在事务链每一环都绑定？
- [ ] “路径相同、身份不同”是否被明确拒绝，而不是只比 Hash？
- [ ] TOCTOU 的残余窗口是否在文档和 UI 中如实说明？
- [ ] 替换失败、回读失败、备份失败是否都有确定语义？
- [ ] 备份是否在恢复成功前不被清理？
- [ ] Windows 九个场景是否有可执行用例，而不是口头承诺？
- [ ] 是否出现“已彻底解决并发覆盖”这类过度声明？
- [ ] 是否引入原生依赖或破坏零依赖基线？
- [ ] 迁移 36 是否与 35 兼容，历史 NULL 是否合法？
- [ ] 跨进程并发恢复是否作为 C3 前置门槛完成？

## 14. 一句话

**C3 不追求“不会发生竞态”，而是让每一次保存都能回答：改的是不是这个文件、有没有被外部改过、失败后能不能恢复。**
