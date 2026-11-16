# M5 Batch C3.1 — 文件身份与安全替换设计（v4，范围冻结）

> 日期：2026-11-16
> 状态：**C3.1 范围与验收标准冻结；未写代码**。
> 前置：C3.0 源码核查 48/48 通过；C3.0 长时压测暂缓。
> v4 修复 v3 的阻断问题：`link(target→displaced)` 后 `unlink(target)` 可能删除并发替换进来的外部文件。
> v4 的核心改变：**不再删除 target 路径**；改为 `rename(target → displaced)` 把“当时在 target 的对象”整体移走并保留，身份不符时恢复，绝不按路径删除用户内容。

## 1. C3.1 范围冻结

### 1.1 范围内

- `FileIdentity` 四要素：路径、文件身份、内容 Hash、业务版本。
- 身份沿 Proposal → Acceptance → Apply Approval → Save Approval → Save Intent 绑定。
- `baseFileIdentity` / `displacedFileIdentity` / `resultFileIdentity` 三身份。
- 句柄来源备份与备份证据等级。
- 安全替换：**rename-away（移动而非删除）+ no-replace link**。
- 进程崩溃恢复；断电/OS 崩溃边界单独标注。
- `strong` / `hash-only` 的执行权限。
- Approval 消费时机表。
- Windows / 文件系统矩阵。
- 迁移 37。

### 1.2 范围外

- C4 多文件、目录级事务。
- 文件重命名/移动后的身份跟随。
- 原生扩展 / `renameat2(RENAME_NOREPLACE)` / `ReplaceFile` / Fork 内核。
- 跨机器共享数据库。
- 断电后的强持久化保证（Windows 明确不承诺）。
- 对“恶意同用户进程主动抢占 `.startnight` 内部路径”的强对抗保证（见 §5.6 威胁模型）。
- 自动清除只读属性、强制结束占用进程。

## 2. 目标与不保证

**目标**：AI 修改的是用户授权的那个文件对象；并发写入不被静默删除或覆盖；失败可解释、可恢复。

**明确不保证**：

- 操作期间 target 路径始终存在。
- 外部文件始终留在原路径（其内容会被移到 displaced，再按情况恢复）。
- 零窗口、无竞争。
- 断电后一定可恢复（Windows 目录项持久性不承诺）。
- 保留 ACL、NTFS ADS、创建时间、所有者（§8 披露）。
- 对恶意同用户进程抢占私有目录内路径的完全防护（§5.6）。

## 3. 文件身份模型

```ts
type IdentityScheme = 'posix-dev-ino' | 'win-volume-fileindex' | 'hash-only';

interface FileIdentity {
  scheme: IdentityScheme;
  path: string;
  volumeId: string | null;
  fileId: string | null;
  contentHash: string;
  size: number;
  capturedAt: number;
}
```

- Windows 文件 ID、POSIX dev/inode、hash-only 必须带 `scheme`，不能混成一个无来源字符串。
- 三身份：

| 身份 | 采集时点 | 必须回答 |
|---|---|---|
| `baseFileIdentity` | 审批绑定与 Save 前验证 | 是否仍是审批时的原文件对象？ |
| `displacedFileIdentity` | rename-away 后 | 实际移走的是不是 base？ |
| `resultFileIdentity` | link(temp→target) 后 | target 是否指向本次 temp 对象？ |

`resultFileIdentity` 必须与 link 前的 temp 对象建立关联：link 前记录 temp 身份，link 后验证 target 身份与 temp 身份一致（硬链接共享同一对象），不能只由路径 Hash 推导。

## 4. 身份绑定点

| 阶段 | 绑定 | 失效条件 |
|---|---|---|
| Proposal | 路径 + base 身份 + Hash + 版本 + identity_support | 身份或内容变化 |
| Review Acceptance | base 身份指纹 | 同上 |
| Apply Approval | base 身份指纹 + 基础 Hash | 同上 |
| Apply Intent | 再次校验目标身份 | 不匹配拒绝 |
| Save Approval | base 身份 + 工作副本 Hash + identity_support | 目标变化 |
| Save Intent | 事务内再次校验 | 回滚，不消费 Approval |
| 替换前 preflight | 句柄 identity + hash | 不匹配 `EXTERNAL_CHANGE` |
| rename-away 后 | displaced 身份 + hash | 与 base 不符 → 外部写入被发现 |
| link(temp→target) 后 | result 身份 + 内容 Hash | 不一致 → 恢复/`recovery_required` |

`target_identity_hash = sha256(scheme|volumeId|fileId|contentHash)`；`hash-only` 只绑定内容 Hash，并标注降级。

## 5. 安全替换协议 v4

### 5.1 为什么 v3 仍不安全

```text
link(target → displaced)   // displaced → A，target → A
外部替换 target            // displaced → A，target → C
unlink(target)             // 删除的是 C，不是 A
```

`link` 的 no-replace 只保护“新路径”；`unlink(target)` 是**按路径删除**，没有“只删除已验证对象”的条件语义。检查与删除之间的竞态无法通过再 stat 一次消除。

### 5.2 可用的原语与诚实结论

| 原语 | 能否按身份条件删除/移动 | 结论 |
|---|---|---|
| POSIX `renameat2(RENAME_NOREPLACE)` | 是 | Node 不暴露；Linux-only |
| Windows `ReplaceFile` | 是（平台语义） | Node 不暴露 |
| Node `unlink(path)` | 否 | 只能按路径删除 |
| Node `rename(src, dst)` | 否，但**移动而非删除** | 会把当时在 src 的对象整体保留到 dst |

**结论**：纯 Node 无法证明“删除的就是已验证对象”。因此 v4 **完全放弃删除 target**，改为移动：

- 无论 target 当时是 A 还是外部 C，`rename(target → displaced)` 都会把它完整移到 displaced；
- 身份校验失败时，把 displaced 恢复回 target，而不是删除；
- 只有我们自己的私有链接与 temp 会被 `unlink`。

### 5.3 私有目录

| 对象 | 位置 | 权限 | 规则 |
|---|---|---|---|
| Backup | `.startnight/save-backups/<transactionId>/` | 0700 | link 放置；EEXIST 时校验已有备份 Hash |
| Temp | target 所在目录，`.<name>.<tx>.startnight-tmp` | 0600 | 与 target 同目录 |
| Displaced | `.startnight/displaced/<transactionId>-<uuid>/original.bin` | 0700 | **每次新建独占目录**；`mkdir` 非递归，EEXIST 即冲突；rename 前 `readdir` 必须为空 |

- `.startnight` 与 target 必须同卷；否则 `UNSUPPORTED_REPLACE`，不降级覆盖。
- 独占目录降低 displaced 被预先占用的风险；它不是对抗恶意同用户进程的证明（§5.6）。

### 5.4 协议阶段

```text
A. Preflight（消费 Save Approval 之前）
  1. 打开 target 句柄；fstat → baseFileIdentity；确认是普通文件
  2. 从句柄读取内容；读取前后 fstat 比较 size/mtime/identity/ctime
  3. 校验读取内容 Hash == 审批绑定的 base contentHash
  4. 从句柄数据写 backup temp → fsync → link 到 backup 最终路径
     （EEXIST 时校验已有备份 Hash）
  5. 写 temp 内容 → fsync → 记录 tempFileIdentity
  6. 再次校验句柄 identity + hash
  7. 创建独占 displaced 目录；确认目录为空；确认与 target 同卷（dev/盘符）
  8. link 能力探测：在 target 目录创建探测文件并 link，成功后清理
     失败 → UNSUPPORTED_REPLACE，不消费 Approval

B. Save Intent（DB 事务）
  9. 消费 Save Approval
 10. 写 saving Intent（base 身份、backup 引用、temp 路径、displaced 目录、identity_support）
  COMMIT

C. 放置（文件系统副作用，审批已消费）
 11. rename(target → displaced/original.bin)      // 移动，不删除
       ENOENT  → target 已消失：冲突，recovery_required
       EXDEV   → 跨卷：UNSUPPORTED_REPLACE，不降级
       EACCES/EBUSY → 失败，target 不变
 12. 采集 displacedFileIdentity + contentHash
       与 base 一致 → 继续
       不一致 → 外部替换被整体移走：
         link(displaced → target)                 // no-replace 恢复
           成功 → unlink(displaced)（仅删除私有链接；对象已在 target）
           EEXIST → 外部又创建了 target；保留 displaced 留证；recovery_required
         返回 EXTERNAL_CHANGE / 冲突，不报成功
 13. link(temp → target)                          // no-replace
       EEXIST → 外部在目标缺失窗口创建了文件：保留它；displaced 留证；recovery_required
 14. 回读 target；校验内容 Hash；采集 resultFileIdentity
       验证 result 身份 == link 前记录的 temp 身份
       不一致 → 保留 temp 作为证据，不报成功
 15. unlink(temp)                                 // 仅在校验通过后删除私有 temp
 16. Version + Receipt（base / displaced / result / identity_support / backup 等级）
```

### 5.5 保证与非保证（精确版）

**保证**：

- 任何时刻都不按路径 `unlink` 用户文件；target 上的对象只会被 `rename` 移走并保留。
- 外部写入若发生在 rename 前，会被整体移入 displaced；身份校验失败时恢复回 target（或保留 displaced 留证）。
- 外部写入若发生在目标缺失窗口，`link(temp→target)` 返回 EEXIST；外部文件保留。
- 外部内容至少保留在 displaced 或 target 之一。
- 回读 Hash 不一致时不报成功。

**不保证**：

- 外部文件仍在原路径（可能在 displaced，等待恢复或人工处理）。
- 操作期间路径连续存在（rename 后到 link 前 target 缺失）。
- 对恶意同用户进程抢占 displaced 目录内路径的完全防护（§5.6）。
- 断电持久性（§7）。

### 5.6 威胁模型与残余风险

- **防护对象**：意外的并发写入者（编辑器、同步客户端、外部脚本）与进程崩溃。
- **不承诺**：恶意同用户进程在 `.startnight` 内主动抢占我们刚创建的 displaced 路径。纯 Node 没有 `RENAME_NOREPLACE`，无法给出形式化证明。
- 若产品需要对抗同用户恶意进程，必须引入平台专用能力（`renameat2` / `ReplaceFile`），不在 C3.1 零依赖范围内。
- 该限制必须写入 UI/文档；不能声称“任意并发下绝对无损”。

### 5.7 残余窗口

1. rename 后到 link 前 target 缺失；外部创建 → EEXIST 冲突。
2. 硬链接不支持 → `UNSUPPORTED_REPLACE`，不降级覆盖。
3. displaced 目录内路径被恶意抢占 → 可能覆盖我们自己的 displaced；用户 target 内容仍不会被删除（rename 移走的是 target 对象）。
4. 新文件对象不继承 ACL/ADS/创建时间/所有者；mode 只 best-effort。
5. displaced Hash 在 rename 后采集；之后通过旧句柄写旧对象会落在 displaced，不影响新 target，但 Receipt 中的 displaced Hash 可能不是最新。

## 6. 备份证据等级

不再用一个布尔值表示“已验证备份”。分级：

```ts
type BackupEvidence =
  | 'snapshot'          // 文件系统级稳定快照（C3.1 不提供）
  | 'content-verified'  // 句柄读取 + 前后 fstat + Hash == 审批绑定 base hash
  | 'hash-consistent';  // 仅记录 Hash，未与审批绑定值比较（不使用）
```

C3.1 使用 `content-verified`：

- 读取前后 fstat 必须一致（size / mtime / identity / ctime）；
- 读取内容 Hash 必须等于审批绑定的 base contentHash；
- 任何一项不满足 → 中止，不消费 Approval；
- Receipt/Audit/UI 记录 `content-verified`，不能写成 `snapshot`。

说明：`content-verified` 证明“备份字节等于审批时的内容 Hash”，不证明源对象在整个读取期间从未被改动；它足以作为恢复副本，但不能称为文件系统快照。

## 7. 持久化边界：进程崩溃 vs 断电

- **进程崩溃**：承诺 target/displaced/temp/backup 至少保留一份完整副本；恢复不伪造成功。
- **断电/OS 崩溃**：文件内容 `fsync`；目录项在 POSIX 上 `fsync` 相关目录；Windows 目录 `fsync` 不可用，**不承诺断电后的目录项持久性**。
- 顺序：

```text
backup/temp 文件 fsync
→ 所在目录 fsync（POSIX）
→ rename(target → displaced)
→ target 目录 + displaced 目录 fsync（POSIX）
→ link(temp → target)
→ target 目录 fsync（POSIX）
→ unlink(temp)
→ temp 目录 fsync（POSIX）
```

- C3-07 分两类：进程崩溃（必须通过）与断电持久化（记录平台限制）。

## 8. Windows / 文件系统矩阵

| 场景 | 预期 |
|---|---|
| 文件被其他进程以不允许删除共享的方式打开 | rename 失败 → 明确错误，原文件不变 |
| 只读属性 | 拒绝写入，不自动改属性 |
| ACL 拒绝写入 | 与只读区分：`EACCES` + ACL 错误 |
| 长路径 > 260 | 统一路径规范化；失败给可读错误 |
| junction / symlink | 打开前后都解析真实路径；指向工作区外拒绝；不一致 → 拒绝 |
| SMB 无法提供可靠身份 | `hash-only`，需显式确认 |
| SMB 不支持硬链接 | `UNSUPPORTED_REPLACE`，拒绝保存 |
| 跨卷 | `EXDEV` → `UNSUPPORTED_REPLACE`，不降级 |
| NTFS ADS / ACL / 创建时间 | 不保证继承；Receipt/UI 明确提示 |
| 杀毒软件短暂锁定 | EPERM/EBUSY 重试；超时失败并保留现场 |
| 双进程同时 Save | 一个成功；另一个 EEXIST/身份不符；冲突方不能覆盖成功方 |

## 9. hash-only 执行约束

| 能力 | 允许的操作 |
|---|---|
| `strong` | 完整身份校验 + 安全替换 |
| `hash-only` | 只允许显式确认过风险的 Save；Approval 记录 `identity_support=hash-only`；仍使用 no-replace 放置 |
| 无法 link | 拒绝 Save（`UNSUPPORTED_REPLACE`），不显示“保存成功” |

UI：“只能校验内容，不能证明是同一文件对象；替换采用不覆盖式放置。”

## 10. Approval 消费时机

| 阶段 | 失败后 Approval |
|---|---|
| 身份不匹配 / 内容变化 | 不消费 |
| 备份校验失败 / 证据不足 | 不消费 |
| temp 写入 / fsync 失败 | 不消费 |
| Save Intent 事务失败 | 回滚，不消费 |
| 放置前探测失败（跨卷 / 无硬链接） | 不消费；`UNSUPPORTED_REPLACE` |
| rename 失败（ENOENT/EACCES/EBUSY） | 已消费；进入失败/冲突，不自动重试 |
| rename 成功、displaced 身份不符 | 已消费；恢复或冲突，不报成功 |
| link(temp→target) EEXIST | 已消费；冲突，不覆盖 |
| link 成功、Receipt 未提交 | 已消费；恢复，不重复替换 |

规则：

- Preflight 全部在消费 Approval 之前。
- 进入放置阶段后审批已消费；即使 rename 因 `EEXIST`/`ENOENT` 失败且没有实际副作用，也按已消费处理，并在 Receipt/Audit 中标注——这是保守策略。
- C3.0 的 fencing 保护数据库状态，不保护文件系统操作。

## 11. 数据模型（迁移 37，未实施）

```sql
ALTER TABLE edit_transactions ADD COLUMN base_identity_scheme TEXT;
ALTER TABLE edit_transactions ADD COLUMN base_volume_id TEXT;
ALTER TABLE edit_transactions ADD COLUMN base_file_id TEXT;
ALTER TABLE edit_transactions ADD COLUMN base_identity_hash TEXT;
ALTER TABLE edit_transactions ADD COLUMN displaced_identity_scheme TEXT;
ALTER TABLE edit_transactions ADD COLUMN displaced_volume_id TEXT;
ALTER TABLE edit_transactions ADD COLUMN displaced_file_id TEXT;
ALTER TABLE edit_transactions ADD COLUMN displaced_content_hash TEXT;
ALTER TABLE edit_transactions ADD COLUMN displaced_path TEXT;
ALTER TABLE edit_transactions ADD COLUMN result_identity_scheme TEXT;
ALTER TABLE edit_transactions ADD COLUMN result_volume_id TEXT;
ALTER TABLE edit_transactions ADD COLUMN result_file_id TEXT;
ALTER TABLE edit_transactions ADD COLUMN result_content_hash TEXT;
ALTER TABLE edit_transactions ADD COLUMN identity_support TEXT;
ALTER TABLE edit_transactions ADD COLUMN backup_evidence TEXT;

ALTER TABLE execution_approvals ADD COLUMN target_identity_hash TEXT;
ALTER TABLE execution_approvals ADD COLUMN identity_support TEXT;

ALTER TABLE document_save_receipts ADD COLUMN identity_support TEXT;
ALTER TABLE document_save_receipts ADD COLUMN backup_evidence TEXT;
ALTER TABLE document_save_receipts ADD COLUMN base_identity_hash TEXT;
ALTER TABLE document_save_receipts ADD COLUMN displaced_identity_hash TEXT;
ALTER TABLE document_save_receipts ADD COLUMN result_identity_hash TEXT;

CREATE TABLE file_save_backups (
  id             TEXT PRIMARY KEY,
  transaction_id TEXT NOT NULL,
  document_id    TEXT NOT NULL,
  content_hash   TEXT NOT NULL,
  evidence       TEXT NOT NULL,
  source_scheme  TEXT,
  source_file_id TEXT,
  backup_path    TEXT NOT NULL,
  bytes          INTEGER NOT NULL,
  created_at     INTEGER NOT NULL
);
```

迁移 36 已用于恢复租约；身份迁移为 37；不重做 35/36。

## 12. 恢复集成

- 崩溃状态：
  - target 存在且 Hash = working，result 身份可验证 → 完成 Receipt 校验。
  - target 缺失、displaced 存在、temp 存在 → `recovery_required`，保留现场；不得自动删除 displaced。
  - target 存在但内容 = 外部写入 / displaced → 冲突，不覆盖。
- 恢复不得伪造 Version/Receipt；不得删除 displaced 证据。
- 恢复仍受 C3.0 lease/claim/fencing 约束；文件操作本身不受数据库 fencing 保护。

## 13. 验收标准（C3-01 .. C3-23）

| ID | 场景 | 期望 |
|---|---|---|
| C3-01 | 正常保存（strong） | Version + Receipt；base/displaced/result 完整；备份 `content-verified` |
| C3-02 | 路径同、身份不同、内容相同 | `FILE_IDENTITY_CHANGED`；不消费 Approval |
| C3-03 | 身份同、内容被外部修改 | `EXTERNAL_CHANGE`；原文件保留 |
| C3-04 | 审批后文件被替换 | Save Approval 失效 |
| C3-05 | 校验后、rename 前外部写入（确定性屏障） | 覆盖“同对象内容变化”与“路径对象替换”；外部内容被移入 displaced 并被识别；不报成功 |
| C3-06 | rename 后、link(temp) 前外部创建 target | EEXIST；外部文件身份与内容保留；不覆盖 |
| C3-07a | rename 后进程崩溃 | target 缺失、displaced 完整；`recovery_required` |
| C3-07b | 断电/OS 崩溃边界 | 只记录平台限制；Windows 不承诺目录项持久化 |
| C3-08 | link(temp) 后、Receipt 前崩溃 | target 完整；恢复不重复替换、不重复 Receipt |
| C3-09 | 备份证据不足 | Hash/长度不符或读取期间 fstat 变化 → 中止，不消费 Approval |
| C3-10 | rename/link 失败 | EBUSY/EACCES/EXDEV 重试后失败；原文件不变 |
| C3-11 | 只读 / ACL 拒绝 | 明确失败；区分只读与 ACL；不改属性 |
| C3-12 | 符号链接 / junction | 打开前后都检查；指向工作区外拒绝 |
| C3-13 | hash-only | UI/Receipt/Audit 标注；需显式风险确认；不声称身份校验 |
| C3-14 | 双进程同时 Save | 一个成功；另一个冲突；冲突方不能覆盖成功方 |
| C3-15 | displaced 身份不符 | 识别外部写入；恢复或保留 displaced；不继续 |
| C3-16 | Receipt 完整性 | 含三身份、scheme、identity_support、backup_evidence |
| C3-17 | 审计完整性 | 记录三身份、能力、备份等级、拒绝原因 |
| C3-18 | Windows 矩阵 | 占用/只读/ACL/长路径/junction/SMB/ADS/跨卷逐项符合 §8 |
| C3-19 | displaced 目录冲突 | 独占目录已存在或非空 → 中止；不覆盖任何已有对象 |
| C3-20 | hash-only 且无硬链接 | `UNSUPPORTED_REPLACE`；拒绝保存，不降级覆盖 |
| C3-21 | preflight 失败 | Approval 未消费；无文件副作用 |
| C3-22 | rename 前外部替换 target（确定性屏障） | 外部文件 C 被 rename 整体移入 displaced；身份不符；恢复 C 到 target 或保留 displaced 留证；C 内容不得被删除；不报成功 |
| C3-23 | 备份证据等级 | 只允许 `content-verified`；不得记录为 `snapshot`；证据不足中止 |

C3-05、C3-22 必须使用确定性阶段屏障，不允许固定 sleep。

## 14. 实施阶段

| 阶段 | 工作 | 进入条件 |
|---|---|---|
| C3.1.1 | FileIdentity 采集、绑定、迁移 37 | 本设计通过 |
| C3.1.2 | 句柄来源备份、证据等级、采集一致性 | C3.1.1 验收 |
| C3.1.3 | rename-away + no-replace link 协议 | 前两阶段验收 |
| C3.1.4 | 崩溃恢复、Receipt、Audit、Approval 状态 | 协议验收 |
| C3.1.5 | Windows 矩阵与完整验收 | 全部阶段 |

每阶段独立提交；不进入 C4。

## 15. 评审检查表

- [ ] 是否还存在按路径删除用户文件的操作？
- [ ] 外部替换的对象是否会被整体移走并保留，而不是删除？
- [ ] displaced 目录是否独占创建，rename 前是否确认为空？
- [ ] 是否明确纯 Node 无法提供条件删除，以及威胁模型边界？
- [ ] 备份是否标记为 `content-verified`，而不是模糊的“已验证”？
- [ ] Preflight 是否全部在消费 Approval 之前？
- [ ] hash-only 是否有执行权限，而不只是标签？
- [ ] 是否明确拒绝覆盖式降级与跨卷降级？
- [ ] C3-22 是否使用确定性屏障并验证外部内容仍存在？
- [ ] 是否仍出现“彻底解决 TOCTOU”“任意并发下绝对无损”的过度声明？

## 16. 一句话

**v4 不删除用户路径上的任何对象：先把“当时在 target 的东西”整体移走并保留，再用 no-replace link 放入新内容；身份不符就恢复或留证，绝不静默丢失外部内容。**
