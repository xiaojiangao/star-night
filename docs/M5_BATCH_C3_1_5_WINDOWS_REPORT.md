# M5 Batch C3.1.5 — Windows 兼容性矩阵

> 日期：2026-11-16
> 前置：C3.1.4 冻结
> 环境：Windows 11 Pro 10.0.26200 · Node 22.19.0 · NTFS 临时卷
> 范围：只验证平台差异。**不改写 C3.1.3/C3.1.4 的安全协议，不进入 C4。**
> 评审：**通过并冻结**。验收边界：Windows 11 + NTFS；其他文件系统不在通过范围。

## 1. 结论

Windows 本机验证通过：

- 文件身份为 `win-volume-fileindex`，能采集 volume/file ID。
- NTFS 硬链接可用，同一对象的两次采集匹配。
- 目录 fsync 不可用（EPERM），如实记录 `dir_fsync = unsupported`。
- junction 被识别为非普通文件，`REPLACE_NON_REGULAR`，displaced 保留。
- 文件被外部程序占用时保存失败，原文件不变。
- 只读文件在消费 Approval 之前被拒绝。
- 文件级崩溃恢复用例在 Windows 上通过（真实子进程 SIGKILL）。

未验证：SMB/FAT/网络文件系统、长路径、ACL 精确语义、跨卷实际行为。

## 2. 矩阵结果

| 维度 | 实测结果 | 结论 |
|---|---|---|
| 文件身份 | `scheme = win-volume-fileindex`；volumeId/fileId 非空 | 通过 |
| 同内容副本 | 复制后 fileId 不同，替换被拒绝（C3.1.1-04） | 通过 |
| 硬链接 | NTFS 支持；link 后两路径同对象；删除别名不影响原名 | 通过 |
| 目录 fsync | `openSync(dir,'r')` → EPERM；记录 `unsupported` | 通过（能力降级） |
| junction / reparse | 能创建 junction；lstat 识别为非普通文件；`REPLACE_NON_REGULAR` | 通过 |
| 文件占用 | PowerShell `FileShare.Read` 锁定；保存失败 EBUSY/EPERM；原文件不变 | 通过 |
| 只读文件 | `FILE_READ_ONLY`；Approval 未消费；属性不变 | 通过（本轮新增检查） |
| 崩溃恢复 | `after-rename` / `after-temp` / `after-link` / `after-placement` SIGKILL 后恢复通过 | 通过 |
| 无硬链接文件系统 | 代码映射 `UNSUPPORTED_REPLACE` | 未实测（无 FAT/SMB 卷） |
| 跨卷 | 代码将 `EXDEV` 映射为 `UNSUPPORTED_REPLACE` | 未实测 |
| 长路径 > 260 | 未覆盖 | NOT VERIFIED |
| ACL / ADS / 创建时间 | POSIX mode 在 Windows 上是合成值；ACL 未验证 | NOT VERIFIED |
| `.startnight` 权限 | 目录/文件按 0700/0600 创建；Windows 上不等于 ACL 语义 | 部分验证 |

## 3. 本轮代码修正

1. **只读文件检查**：备份 preflight 与替换前检查 owner write bit；只读返回 `FILE_READ_ONLY`，不消费 Approval。
2. **不支持的安全放置**：`link` 返回 EPERM/EXDEV/ENOTSUP/EINVAL 时映射为 `UNSUPPORTED_REPLACE`，不退化为“先删后写”。
3. **跨卷替换**：`rename` 返回 EXDEV 时映射为 `UNSUPPORTED_REPLACE`。
4. 没有降低 C3.1.3 的替换安全标准；没有为提高 Windows 成功率绕过 no-replace。

## 4. 测试

```text
npm run test:windows   5/5
npm run test:replace   9/9（含只读）
npm run test:backup    16/16
npm test               401/401
arch:lint              PASS
```

Windows 专项覆盖：

- 身份 scheme 与同一对象比较
- NTFS 硬链接
- 目录 fsync 能力记录
- junction/reparse 识别与证据保留
- 外部程序占用时的明确失败

崩溃恢复用例沿用 `tests/recovery-file.test.mjs`，在 Windows 上以真实子进程 SIGKILL 运行。

## 5. 已知限制

1. **没有 FAT/SMB/网络卷**：`UNSUPPORTED_REPLACE` 分支只做了代码映射，没有真实文件系统验证。
2. **长路径未覆盖**：未验证 >260 字符路径的 Node/libuv 行为。
3. **ACL/ADS 未验证**：POSIX mode 位不能代表 Windows ACL；不承诺保留 ACL、ADS、创建时间。
4. **文件占用测试依赖 PowerShell**：通过 `FileShare.Read` 模拟；不同外部程序（Excel/杀毒）共享模式可能不同。
5. **目录 fsync 不可用**：Windows 断电持久性仍不承诺，只承诺进程崩溃恢复。
6. **junction 仅验证目录 junction**：文件 symlink 需要额外权限，未在本轮覆盖。

## 6. 阶段状态

C3.1.5 完成本机 Windows 验证；不代表所有 Windows 文件系统/权限组合已验证。

C4 多文件、Windows 全矩阵扩展均未启动。
