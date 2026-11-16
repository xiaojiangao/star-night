# M5 Batch C3.1 — 文件身份与安全替换设计（v3，范围冻结）

> 日期：2026-11-16
> 状态：**C3.1 范围与验收标准冻结；未写代码**。
> 前置：C3.0 源码核查 48/48 通过；C3.0 长时压测暂缓，不阻塞 C3.1。
> v3 修正 v2 的两个问题：`rename(target → displaced)` 可能覆盖已有 displaced；把“回读 Hash 正确”当成并发安全的证据。
> 协议从 rename-away 改为 **link-away + unlink + no-replace link**。

## 1. C3.1 范围冻结

### 1.1 范围内

- `FileIdentity` 四要素：路径、文件身份、内容 Hash、业务版本。
- 身份沿 Proposal → Review Acceptance → Apply Approval → Save Approval → Save Intent 绑定。
- `baseFileIdentity` / `displacedFileIdentity` / `resultFileIdentity` 三身份。
- 句柄来源备份与采集期间一致性校验。
- 安全替换：**link-away + unlink(target) + link(temp → target)**，所有放置均为 no-replace。
- 进程崩溃恢复；断电/OS 崩溃的持久化边界单独标注。
- 身份能力降级（`strong` / `hash-only`）的执行权限，不只是展示。
- Approval 消费时机表。
- Windows / 文件系统矩阵。
- 迁移 37。

### 1.2 范围外

- C4 多文件、目录级事务。
- 文件重命名/移动后的身份跟随。
- 原生扩展 / `renameat2` / `ReplaceFile` / Fork 内核。
- 跨机器共享数据库。
- 断电后的强持久化保证（Windows 上明确不承诺）。
- 自动清除只读属性、强制结束占用进程。
- 把任何单一 Hash 校验描述成并发安全。

## 2. 目标与非保证

**目标**：AI 修改的是用户授权的那个文件对象；并发写入不被静默覆盖；失败可解释、可恢复。

**明确不保证**：

- 操作期间 target 路径始终存在。
- 外部文件始终留在原路径（只保证其内容不丢失，可能被移动到 displaced）。
- 零窗口、无竞争。
- 断电后一定可恢复（仅承诺进程崩溃范围内的恢复；断电见 §7）。
- 保留 ACL、NTFS ADS、创建时间、所有者（§8 单独披露）。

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

- Windows 文件 ID、POSIX dev/inode、hash-only 必须带 `scheme`，不能混成一个无来源的字符串。
- `support = strong` 仅当 `scheme` 非 `hash-only` 且 volumeId/fileId 非空。
- 三身份：

| 身份 | 采集时点 | 必须回答 |
|---|---|---|
| `baseFileIdentity` | 审批绑定与 Save 前验证 | 是否仍是审批时的原文件对象？ |
| `displacedFileIdentity` | link-away 后 | 实际移走的是否就是 base？ |
| `resultFileIdentity` | link(temp→target) 后 | target 是否指向本次 temp 对象？ |

`resultFileIdentity` 不能只由路径 Hash 推导：必须在 link 前记录 temp 身份，link 后验证 target 身份与 temp 身份一致（硬链接共享同一文件对象）。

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
| link-away 后 | displaced 身份 + hash | 与 base 不符 → 外部写入被发现 |
| link(temp→target) 后 | result 身份 + 内容 Hash | 不一致 → 恢复/`recovery_required` |

`target_identity_hash = sha256(scheme|volumeId|fileId|contentHash)`；`hash-only` 时只绑定内容 Hash，并标注降级。

## 5. 安全替换协议

### 5.1 为什么不用 rename

`rename(source, dest)` 在目标已存在时可能替换目标。这既能覆盖 target，也能覆盖 `displaced`。随机文件名只降低碰撞概率，不是 no-replace 语义。

`fs.link(existing, newPath)` 在 `newPath` 已存在时返回 `EEXIST`，是 Node 可用的 no-replace 原语。协议全部放置操作改用 link。

### 5.2 目录信任边界

| 对象 | 位置 | 权限 | 规则 |
|---|---|---|---|
| Backup | `.startnight/save-backups/<transactionId>/` | 0700 | 文件名含 contentHash；link 放置，EEXIST 时校验已有备份 |
| Temp | target 所在目录，`.<name>.<tx>.startnight-tmp` | 0600 | 与 target 同目录，保证最终 link 同卷 |
| Displaced | `.startnight/displaced/<transactionId>/<contentHash>-<uuid>` | 0700 | 每次唯一；link 放置；**任何情况下不覆盖已有对象** |

- `.startnight` 与 target 必须在同一卷；否则返回 `UNSUPPORTED_REPLACE`，不临时换覆盖式保存。
- 目录隔离是正确性边界，不是安全边界：同一用户的其他进程仍可访问；因此所有放置都必须自身 no-replace。

### 5.3 协议阶段

```text
A. Preflight（在消费 Save Approval 之前）
  1. 打开 target 句柄，fstat → baseFileIdentity
  2. 从句柄读取内容；读取前后各 fstat 一次
     size/mtime/identity 变化 → EXTERNAL_CHANGE，重试或中止
  3. 校验 contentHash == 审批绑定 Hash
  4. 从句柄数据写 backup temp → fsync → link 到 backup 最终路径（EEXIST 校验已有备份）
  5. 写 temp 内容 → fsync → 记录 tempFileIdentity
  6. 再次校验句柄 identity + hash

B. Save Intent（DB 事务）
  7. 消费 Save Approval
  8. 写 saving Intent（base 身份、backup 引用、temp 路径、identity_support）
  COMMIT

C. 放置（文件系统副作用，审批已消费）
  9.  link(target → displaced)
      EEXIST → 冲突：不覆盖，进入 recovery_required
 10.  unlink(target)
      失败 → 移除刚创建的 displaced link，原文件仍在，进入失败
 11.  校验 displacedFileIdentity + contentHash
      与 base 不符 → 外部写入被移走：
        target 不存在 → link(displaced → target) 恢复原路径；成功后 unlink(displaced) 去掉额外链接
        target 已存在 → 保留外部文件，displaced 留证，recovery_required
 12.  link(temp → target)
      EEXIST → 外部在窗口中创建了 target：保留它，displaced 留证，recovery_required
 13.  unlink(temp)
 14.  回读 target，校验内容 Hash；采集 resultFileIdentity
      验证 target 身份 == link 前记录的 temp 身份
 15.  Version + Receipt（base / displaced / result / identity_support）
```

### 5.4 保证与非保证（精确版）

**保证**：

- displaced 路径已有对象时，`link` 返回 EEXIST，不覆盖、不删除。
- link-away 捕获的对象与 base 不符时，不继续成功路径；外部内容留在 displaced 或恢复回 target。
- link(temp→target) 时 target 已存在，返回 EEXIST，不覆盖外部文件。
- 外部写入的内容至少保留在 displaced 或 target 之一。
- 回读 Hash 不一致时不报成功。

**不保证**：

- 外部文件仍在原路径（可能被移入 displaced）。
- 操作期间路径连续存在（unlink 后到 link 前 target 缺失）。
- 检测到冲突前的所有中间状态都能自动还原。
- 断电持久性（§7）。

### 5.5 残余窗口

1. `unlink(target)` 到 `link(temp→target)` 之间 target 缺失。
2. 外部进程可在该窗口创建 target → link EEXIST，进入冲突。
3. 硬链接不支持的文件系统 → 拒绝保存（`UNSUPPORTED_REPLACE`），不降级为覆盖。
4. 同一用户的其他进程可访问 `.startnight`；no-replace 由 link 保证，不依赖目录权限。
5. 新文件对象不继承 ACL/ADS/创建时间/所有者；mode 只 best-effort。
6. displaced 的 Hash 在 link-away 后采集；之后若有进程通过已打开句柄继续写旧对象，内容会落在 displaced，不影响新 target，但 Receipt 中的 displaced Hash 可能不再是最新。外部内容仍然保留，只是需要人工核对。

## 6. 备份与采集一致性

- 来源：已验证句柄读出的字节；不是路径二次读取。
- 读取前后 `fstat` 必须一致（size / mtime / identity）；否则 `EXTERNAL_CHANGE`，备份无效。
- 备份 Hash、长度与句柄记录一致；不一致中止，不消费 Approval。
- 备份最终放置用 link（no-replace）；若目标已存在，校验其 Hash 与本次一致，否则中止。
- 句柄绑定对象，不保证对象内容在读取期间不变；因此必须做前后 fstat + 内容 Hash 校验。无法证明稳定版本时，不把备份称为“已验证原始版本”。

## 7. 持久化边界：进程崩溃 vs 断电

### 7.1 进程崩溃

C3.1 承诺：任何一步进程被强杀，target / displaced / temp / backup 至少保留一份完整副本；恢复不伪造成功。

### 7.2 断电 / OS 崩溃

- 文件内容：temp/backup 写入后 `fsync(file)`。
- 目录项：POSIX 上对相关目录 `fsync`；Windows 上目录 `fsync` 不可用，**不承诺断电后的目录项持久性**。
- 顺序：

```text
temp/backup 文件 fsync
→ 所在目录 fsync（POSIX）
→ link 放置
→ 相关目录 fsync（POSIX）
→ 下一步
```

- Windows 上明确声明：**C3.1 只保证进程崩溃恢复，不保证断电后的替换原子性**。
- C3-07 拆成两类用例：进程崩溃（必须通过）与断电持久化（记录为平台限制）。

## 8. Windows / 文件系统矩阵

| 场景 | 预期 |
|---|---|
| 文件被其他进程以不允许删除共享的方式打开 | link/unlink 失败 → 明确错误，原文件不变 |
| 只读属性 | 拒绝写入，不自动改属性 |
| ACL 拒绝写入 | 与只读区分：`EACCES` + ACL 错误，不误报只读 |
| 长路径 > 260 | 统一路径规范化；失败给可读错误 |
| junction / symlink | 打开句柄前后都解析真实路径；指向工作区外拒绝；检查与使用不一致 → 拒绝 |
| SMB 无法提供可靠文件身份 | `hash-only`，需显式确认 |
| SMB 不支持硬链接 | `UNSUPPORTED_REPLACE`，拒绝保存，不降级覆盖 |
| NTFS ADS / ACL / 创建时间 | 不保证继承；Receipt/UI 明确提示 |
| 杀毒软件短暂锁定 | EPERM/EBUSY 重试；超时失败并保留现场 |
| 双进程同时 Save | 一个成功；另一个 EEXIST/身份不符；冲突方不能覆盖成功方 |

## 9. hash-only 执行约束

| 能力 | 允许的操作 |
|---|---|
| `strong` | 完整身份校验 + 安全替换 |
| `hash-only` | 只允许显式确认过风险的 Save；Approval 记录 `identity_support=hash-only` 与确认；仍使用 no-replace 放置 |
| 无法 link | 拒绝 Save（`UNSUPPORTED_REPLACE`），不显示“保存成功” |

- UI 必须说明：“只能校验内容，不能证明是同一文件对象；替换采用不覆盖式放置。”
- 不允许 UI 标注降级、底层却执行与 strong 相同的覆盖式操作。

## 10. Approval 消费时机

| 阶段 | 失败后 Approval |
|---|---|
| 身份不匹配 | 不消费 |
| 内容变化 | 不消费 |
| 备份校验失败 | 不消费 |
| temp 写入 / fsync 失败 | 不消费 |
| Save Intent 事务失败 | 回滚，不消费 |
| link-away EEXIST | 已消费？未消费则回滚；若已进入放置阶段则进入冲突，不重试 |
| unlink(target) 失败 | 移除 displaced link；进入失败，不重复执行 |
| displaced 校验失败 | 已消费；进入冲突/恢复，不误报成功 |
| link(temp→target) EEXIST | 已消费；进入冲突/恢复，不覆盖 |
| link 成功、Receipt 未提交 | 已消费；进入恢复，不重复替换 |

规则：

- Preflight 全部在消费 Approval 之前；失败不消耗审批。
- 进入文件放置阶段后，审批已消费；任何冲突都进入恢复，不允许自动重试同一事务。
- C3.0 的 fencing 保护数据库状态，不保护文件系统操作本身。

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
ALTER TABLE edit_transactions ADD COLUMN result_identity_scheme TEXT;
ALTER TABLE edit_transactions ADD COLUMN result_volume_id TEXT;
ALTER TABLE edit_transactions ADD COLUMN result_file_id TEXT;
ALTER TABLE edit_transactions ADD COLUMN result_content_hash TEXT;
ALTER TABLE edit_transactions ADD COLUMN identity_support TEXT;

ALTER TABLE execution_approvals ADD COLUMN target_identity_hash TEXT;
ALTER TABLE execution_approvals ADD COLUMN identity_support TEXT;

ALTER TABLE document_save_receipts ADD COLUMN identity_support TEXT;
ALTER TABLE document_save_receipts ADD COLUMN base_identity_hash TEXT;
ALTER TABLE document_save_receipts ADD COLUMN displaced_identity_hash TEXT;
ALTER TABLE document_save_receipts ADD COLUMN result_identity_hash TEXT;

CREATE TABLE file_save_backups (
  id             TEXT PRIMARY KEY,
  transaction_id TEXT NOT NULL,
  document_id    TEXT NOT NULL,
  content_hash   TEXT NOT NULL,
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
  - target 缺失、displaced 存在、temp 存在 → `recovery_required`，保留现场。
  - target 存在但内容 = displaced（外部内容）→ 冲突，不覆盖。
- 恢复不得伪造 Version/Receipt；不得删除 displaced 证据。
- 恢复仍受 C3.0 lease/claim/fencing 约束；文件操作本身不受数据库 fencing 保护。

## 13. 验收标准（C3-01 .. C3-21）

| ID | 场景 | 期望 |
|---|---|---|
| C3-01 | 正常保存（strong） | Version + Receipt；base/displaced/result 完整；备份来自句柄 |
| C3-02 | 路径同、身份不同、内容相同 | `FILE_IDENTITY_CHANGED`；不消费 Approval |
| C3-03 | 身份同、内容被外部修改 | `EXTERNAL_CHANGE`；原文件保留 |
| C3-04 | 审批后文件被替换 | Save Approval 失效 |
| C3-05 | 校验后、link-away 前外部写入（确定性屏障） | 覆盖“同对象内容变化”与“路径对象替换”两种；外部内容进入 displaced 并被识别；不报成功 |
| C3-06 | link-away 后、link(temp) 前外部创建 target | EEXIST；外部文件身份与内容保留；不覆盖 |
| C3-07a | 进程在 link-away 后崩溃 | target 缺失、displaced 完整；`recovery_required` |
| C3-07b | 断电/OS 崩溃边界 | 仅记录平台限制；Windows 不承诺目录项持久化 |
| C3-08 | link(temp) 后、Receipt 前进程崩溃 | target 完整；恢复不重复替换、不重复 Receipt |
| C3-09 | 备份 Hash/长度不符，或采集期间 fstat 变化 | 中止，不消费 Approval |
| C3-10 | unlink/link EBUSY/EACCES | 重试后失败；原文件不变 |
| C3-11 | 只读 / ACL 拒绝 | 明确失败；区分只读与 ACL；不改属性 |
| C3-12 | symlink/junction 指向工作区外 | 打开前后都检查；拒绝 |
| C3-13 | hash-only | UI/Receipt/Audit 标注；需显式风险确认；不声称身份校验 |
| C3-14 | 两个真实进程同时保存 | 一个成功；另一个冲突；冲突方不能覆盖成功方 |
| C3-15 | displaced 身份与 base 不符 | 识别外部写入；可恢复；不继续 |
| C3-16 | Receipt 完整性 | 含三身份、scheme、identity_support |
| C3-17 | 审计完整性 | 记录三身份、能力、拒绝原因 |
| C3-18 | Windows 矩阵 | 占用/只读/ACL/长路径/junction/SMB/ADS 逐项符合 §8 |
| C3-19 | displaced 路径预先存在或被并发创建 | `link` EEXIST；已有 displaced 不被覆盖或删除 |
| C3-20 | hash-only 且无硬链接支持 | `UNSUPPORTED_REPLACE`；拒绝保存，不降级覆盖 |
| C3-21 | preflight 失败 | Approval 未消费；无文件副作用 |

C3-05 必须使用确定性阶段屏障，不允许仅靠固定 sleep 模拟竞态。

## 14. 实施阶段

| 阶段 | 工作 | 进入条件 |
|---|---|---|
| C3.1.1 | FileIdentity 采集、绑定、迁移 37 | 本设计通过 |
| C3.1.2 | 句柄来源备份与采集一致性 | C3.1.1 验收 |
| C3.1.3 | link-away + unlink + no-replace link 协议 | 前两阶段验收 |
| C3.1.4 | 崩溃恢复、Receipt、Audit、Approval 状态 | 协议验收 |
| C3.1.5 | Windows 矩阵与完整验收 | 全部阶段 |

每阶段独立提交；不进入 C4。

## 15. 评审检查表

- [ ] displaced 的放置是否真正 no-replace，而不是随机命名？
- [ ] 是否区分“外部内容不丢失”与“外部文件仍在原路径”？
- [ ] 是否明确进程崩溃与断电的持久化边界？
- [ ] 备份是否来自句柄，且读取前后 fstat 一致？
- [ ] hash-only 是否有执行权限约束，而不只是标签？
- [ ] Approval 消费时机是否覆盖所有失败阶段？
- [ ] result 身份是否与 temp 对象建立可验证关联？
- [ ] 是否明确拒绝覆盖式降级？
- [ ] C3-05 是否使用确定性屏障并验证外部内容仍存在？
- [ ] 是否仍出现“彻底解决 TOCTOU”“绝不会覆盖”的过度声明？

## 16. 一句话

**C3.1 不承诺消灭竞态；它承诺：放置永不覆盖已有对象，外部内容不会静默消失，不确定状态不会被伪装成成功。**
