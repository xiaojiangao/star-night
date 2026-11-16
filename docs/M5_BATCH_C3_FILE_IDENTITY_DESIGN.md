# M5 Batch C3.1 — 文件身份与安全替换设计（v2，范围冻结）

> 日期：2026-11-16
> 状态：**C3.1 范围与验收标准冻结；未写代码**。
> 前置：C3.0 源码核查 48/48 通过；C3.0 长时压测暂缓，不阻塞 C3.1。
> 本版替换 v1 中不可成立的 TOCTOU 承诺。v1 的“回读 Hash 一致即成功”不再作为并发覆盖的证据。

## 1. C3.1 范围冻结

### 1.1 范围内

- `FileIdentity`：路径、文件身份、内容 Hash、业务版本四要素。
- 身份沿 Proposal → Review Acceptance → Apply Approval → Save Approval → Save Intent 绑定。
- `baseFileIdentity` / `displacedFileIdentity` / `resultFileIdentity` 三身份区分。
- 备份必须来自经过验证的同一文件对象（句柄读取），不能先 stat 路径再复制。
- 安全替换协议：**rename-away + no-replace link**（见 §5）。
- 替换后的身份与内容核验；失败/崩溃后的收敛与恢复。
- 身份能力降级（`strong` / `hash-only`）在 UI、Receipt、Audit 中显式标注。
- Windows 文件占用、只读、长路径、junction、SMB 降级的验证。
- 迁移 37（身份字段与备份表）。

### 1.2 范围外

- C4 多文件事务、目录级事务。
- 文件重命名/移动后的身份跟随。
- 原生扩展 / `renameat2` / 内核 Fork。
- 跨机器共享数据库。
- 自动清除只读属性、强制结束占用进程。
- 把“回读 Hash 一致”描述成并发安全。

## 2. 目标

确保 AI 修改的是**用户授权的那一个文件对象**，并且：

1. 路径相同但文件身份不同 → 拒绝。
2. 检查与替换之间外部写入 → 不静默覆盖，外部内容必须可被保留和识别。
3. 替换失败或崩溃 → 原文件或外部写入至少有一份完整副本，可恢复。
4. 文件系统不支持身份 → 明确降级，不冒充强身份。

## 3. 文件身份模型

```ts
interface FileIdentity {
  path: string;
  volumeId: string | null;
  fileId: string | null;
  contentHash: string;
  size: number;
  capturedAt: number;
  support: 'strong' | 'hash-only';
}
```

三身份必须分开：

| 身份 | 含义 | 何时采集 |
|---|---|---|
| `baseFileIdentity` | 用户批准修改时指向的原文件对象 | Proposal / Acceptance / Approval 绑定 |
| `displacedFileIdentity` | 替换时被移走的那个文件对象 | rename-away 后立即采集 |
| `resultFileIdentity` | 保存成功后目标路径上的新文件对象 | link + 回读后采集 |

**不能把 `target_file_id` 同时用于保存前和保存后。** rename/link 后目标通常是新文件对象，身份必然变化。

判定：

- 路径同、`baseFileIdentity` 不同 → `FILE_IDENTITY_CHANGED`，拒绝。
- 身份同、内容 Hash 不同 → 外部修改，拒绝。
- `support = hash-only` → 只能承诺“内容相同”，不能承诺“同一文件对象”。

## 4. 身份绑定点

| 阶段 | 绑定 | 失效条件 |
|---|---|---|
| 生成提案 | 路径 + base 身份 + 基础 Hash + 版本 | 目标身份或内容变化 |
| Review Acceptance | base 身份指纹 | 同上 |
| Apply Approval | base 身份指纹 + 基础 Hash | 同上 |
| Apply Intent | 再次校验目标身份 | 不匹配拒绝 |
| Save Approval | base 身份 + 工作副本 Hash | 目标变化 |
| Save Intent | 事务内再次校验 | 回滚，不消费 Approval |
| 替换前 | 已验证句柄的 identity + hash | 不匹配 `EXTERNAL_CHANGE` |
| rename-away 后 | displaced 身份 + hash | 与 base 不符 → 外部写入被发现 |
| link + 回读后 | result 身份 + 内容 Hash | 不一致 → 恢复/`recovery_required` |

Approval 必须绑定 `target_identity_hash = sha256(volumeId|fileId|contentHash)`；`support = hash-only` 时绑定内容 Hash，并在审批记录中标注。

## 5. TOCTOU：为什么 v1 不成立，以及 v2 协议

### 5.1 v1 的逻辑漏洞

```text
检查 F1/A → 备份 A → 再检查 F1/A → 关闭句柄 → rename(B)
                                                      ↑
                                        外部写入 C 发生在这里
```

`rename(B)` 直接覆盖 C；回读 B 的 Hash 正确，系统误以为保存成功。备份 A 不能恢复 C。

**结论：回读 Hash 只能证明“最终内容是我们写的”，不能证明“过程中没有覆盖别人的写入”。**

### 5.2 平台能力核查

| 能力 | 可用性 | 结论 |
|---|---|---|
| POSIX `renameat2(RENAME_EXCHANGE)` | Linux 3.15+；macOS 无 | Node 不暴露，需原生扩展 |
| Windows `ReplaceFile` / 事务化替换 | Win32 API；Node 不暴露 | 需原生扩展 |
| Node `fs.rename` | 跨平台 | 覆盖式，不保留被替换对象 |
| Node `fs.link` + `fs.unlink` | 同卷硬链接；NTFS/APFS/ext4 支持 | **可用作 no-replace 放置** |

不引入原生扩展。C3.1 采用 **rename-away + no-replace link**，放弃“原子交换”的说法。

### 5.3 选定协议

```text
1. 打开目标句柄，fstat + 从句柄读取内容
   校验 baseFileIdentity 与 contentHash
2. 从同一句柄数据写备份（temp + fsync + rename）
3. 写新内容到同目录 temp，fsync
   将 temp 的 mode 设为原文件 mode（best-effort；所有权/ACL 不强制）
4. 再次通过句柄校验 identity + contentHash
5. rename(target → displaced)          // 原子移走，保留被替换对象
6. 采集 displaced 身份与 Hash
   若与 base 不符 → 外部写入被发现：恢复/冲突，不继续
7. link(temp → target)                 // no-replace：target 已存在则 EEXIST
   若 EEXIST → 外部在窗口中创建了文件：保留它，不覆盖，进入冲突/恢复
8. unlink(temp)；fsync 目录
9. 重新打开 target，校验内容 Hash
   采集 resultFileIdentity
10. Version + Receipt（记录 base / displaced / result 与 capability）
```

### 5.4 这个协议保证了什么

- 外部在步骤 4 前写入 → displaced 或内容校验发现，拒绝。
- 外部在步骤 5 前写入 → 被 rename 到 displaced，步骤 6 发现身份/内容不符；外部内容被保留。
- 外部在步骤 5–7 之间创建 target → `link` 返回 EEXIST；外部文件保留，不覆盖。
- 外部在步骤 9 前修改 target → 回读 Hash 不符；不报成功，进入恢复。
- 崩溃在任何一步 → displaced / temp / target 至少保留一份完整副本。

### 5.5 残余窗口（必须如实披露）

1. 步骤 5–7 之间 target 短暂不存在；其他进程可能观察到“文件消失”。
2. `fs.link` 在 FAT / 部分 SMB / 不支持硬链接的文件系统上失败 → 降级为 rename 覆盖，或直接拒绝保存（见 §8）。
3. 崩溃恢复依赖 displaced/temp 的命名与审计；不是跨系统原子事务。
4. 不承诺零窗口、不承诺阻止外部进程写入；承诺“不静默丢失外部内容 + 可检测 + 可恢复”。
5. 新文件对象**不保证继承**原文件的 ACL、NTFS ADS、创建时间与所有者；mode 只做 best-effort 保留。需要完整保留时，应使用平台 API 或明确告知用户。
6. `fs.link` 是硬链接；在 FAT、部分 SMB、权限受限目录会失败。失败时不得静默退回覆盖式 rename。

### 5.6 明确拒绝的说法

- “回读 Hash 一致，所以没有并发覆盖。”
- “原子 rename 解决了 TOCTOU。”
- “绝对不会覆盖用户的新内容。”

## 6. 备份

- 来源：步骤 1 的**已验证句柄数据**，不是重新按路径读取。
- 校验：备份 Hash、长度与句柄采集记录一致；不一致中止。
- 路径：`.startnight/save-backups/<transactionId>/<contentHash>.bin`。
- 写入：temp + fsync + rename。
- 保留：恢复成功前不清理；`recovery_required` 时保留现场。
- displaced 文件保留到事务终态，供人工恢复与审计。

## 7. 身份能力降级

```ts
type IdentitySupport = 'strong' | 'hash-only';
```

降级条件：`volumeId` / `fileId` 不可用（FAT、部分 SMB、虚拟文件系统、权限不足）。

必须显式出现在：

| 位置 | 内容 |
|---|---|
| Proposal / Acceptance / Approval | `identitySupport` 与身份指纹 |
| Save Receipt | `identity_support`、base/displaced/result 身份 |
| Audit | 能力等级与降级原因 |
| UI 保存确认 | “当前文件系统只能校验内容，不能校验文件身份” |

`hash-only` 不得显示“身份已验证”，只能显示“内容一致”。

## 8. Windows / 文件系统矩阵

| 场景 | 期望 |
|---|---|
| Excel/Word 占用 | rename-away 失败 → 明确错误，原文件不变 |
| 只读文件 | 失败，不自动改属性 |
| 长路径 > 260 | Node 长路径支持或 `\\?\`；失败给可读错误 |
| junction / symlink | 解析真实路径；指向工作区外拒绝 |
| FAT / 无硬链接 SMB | `link` 失败 → 标记 `hash-only` 或拒绝保存，不静默降级为覆盖 |
| NTFS ACL / ADS / 创建时间 | 新文件对象可能不继承；明确披露，不承诺保留 |
| 杀毒软件短暂锁定 | EPERM/EBUSY 重试；超时失败并保留现场 |
| 双进程同时 Save | 一个成功；另一个 EEXIST/身份不符，外部内容保留 |
| 崩溃在 rename-away 后 | target 缺失、displaced 完整；恢复可判定 |
| 崩溃在 link 后 | target 完整、temp 残留；清理并核对 Receipt |

## 9. 数据模型（迁移 37，未实施）

```sql
ALTER TABLE edit_transactions ADD COLUMN base_volume_id TEXT;
ALTER TABLE edit_transactions ADD COLUMN base_file_id TEXT;
ALTER TABLE edit_transactions ADD COLUMN base_identity_hash TEXT;
ALTER TABLE edit_transactions ADD COLUMN displaced_volume_id TEXT;
ALTER TABLE edit_transactions ADD COLUMN displaced_file_id TEXT;
ALTER TABLE edit_transactions ADD COLUMN displaced_content_hash TEXT;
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
  source_file_id TEXT,
  backup_path    TEXT NOT NULL,
  bytes          INTEGER NOT NULL,
  created_at     INTEGER NOT NULL
);
```

约束：

- 迁移 36 已用于恢复租约；身份迁移为 **37**。
- 身份字段允许 NULL，兼容历史事务与 `hash-only`。
- 不重做迁移 35/36。

## 10. 恢复集成

- 安全替换在 C3.0 的 Save Intent 事务之后执行；fencing 保护数据库状态，不保护文件系统。
- 崩溃状态：
  - target 存在且 Hash = working → 完成 Version/Receipt 校验。
  - target 缺失、displaced 存在、temp 存在 → 不自动完成，进入 `recovery_required`，保留现场。
  - target 存在但 Hash = displaced（外部内容）→ 不覆盖，进入冲突。
- 恢复不得伪造 Version/Receipt；不得删除 displaced 证据。

## 11. C3.1 验收标准（C3-01 .. C3-18）

| ID | 场景 | 期望 |
|---|---|---|
| C3-01 | 正常保存（strong） | Version + Receipt；记录 base/displaced/result；备份来自句柄 |
| C3-02 | 路径同、身份不同、内容相同 | `FILE_IDENTITY_CHANGED`；不消费 Approval |
| C3-03 | 身份同、内容被外部修改 | `EXTERNAL_CHANGE`；原文件保留 |
| C3-04 | 审批后文件被替换 | Save Approval 失效 |
| C3-05 | 第二次校验后、rename-away 前外部写入 | 外部内容进入 displaced 并被识别；不报成功；外部内容不丢失 |
| C3-06 | rename-away 后、link 前外部创建 target | `link` EEXIST；外部文件保留；不覆盖 |
| C3-07 | rename-away 后崩溃 | target 缺失、displaced 完整；`recovery_required`，不伪造成功 |
| C3-08 | link 后、Receipt 前崩溃 | target 完整；恢复核对 Receipt/Version，不重复写 |
| C3-09 | 备份 Hash/长度与句柄记录不符 | 中止保存，不消费 Approval |
| C3-10 | rename EBUSY/EACCES | 重试后失败；原文件不变 |
| C3-11 | 只读文件 | 明确失败；不改属性 |
| C3-12 | symlink/junction 指向工作区外 | 拒绝 |
| C3-13 | hash-only 文件系统 | UI/Receipt/Audit 标注降级；不声称身份校验 |
| C3-14 | 两个真实进程同时保存 | 一个成功；另一个冲突；外部内容保留；不产生两个成功 Receipt |
| C3-15 | displaced 身份与 base 不符 | 识别外部写入；恢复/冲突；不继续 |
| C3-16 | Receipt 完整性 | 含 base/displaced/result 与 identity_support |
| C3-17 | 审计完整性 | 记录三身份、能力等级、拒绝原因 |
| C3-18 | Windows 矩阵 | 占用/只读/长路径/junction/SMB/ACL/ADS 逐项符合 §8；不承诺未验证的属性保留 |

C3-05 的验收重点是：**外部写入的内容必须仍然存在**（displaced 或 target），而不是“回读 B 的 Hash 正确”。

## 12. 实施阶段

| 阶段 | 内容 | 门禁 |
|---|---|---|
| C3.1.1 | FileIdentity 采集、绑定、迁移 37 | C3-02/03/04/13/16/17 |
| C3.1.2 | 备份（句柄来源）与替换协议 | C3-01/05/06/09/10/11/12/15 |
| C3.1.3 | 崩溃恢复与 Receipt 校验 | C3-07/08/14 |
| C3.1.4 | Windows / 文件系统矩阵 | C3-18 |
| C3.1.5 | 报告与评审 | 全量 + 真实故障证据 |

每阶段独立提交；不进入 C4。

## 13. 评审检查表

- [ ] 是否承认“回读 Hash 不能证明没有并发覆盖”？
- [ ] 是否保留 displaced 对象，并能采集其身份与内容？
- [ ] 是否在 link 失败/EEXIST 时保留外部内容，而不是覆盖或删除？
- [ ] 备份是否来自已验证句柄，而不是路径二次读取？
- [ ] base/displaced/result 三身份是否分开存储与审计？
- [ ] `hash-only` 是否在 UI/Receipt/Audit 全部显式降级？
- [ ] 是否明确残余窗口（target 短暂缺失、SMB/FAT 不支持 link）？
- [ ] 是否出现“彻底解决 TOCTOU”“绝不会覆盖”的过度声明？
- [ ] 是否引入原生依赖或 Fork 内核？
- [ ] 迁移 37 是否与 35/36 兼容，历史 NULL 是否合法？

## 14. 一句话

**C3.1 不承诺消灭竞态；它承诺：被移走的文件可验证，被外部写入的内容不会静默消失，失败可以解释和恢复。**
