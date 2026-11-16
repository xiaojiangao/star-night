# M5 Batch C3.1.3 — rename-away + no-replace link 替换协议

> 日期：2026-11-16
> 前置：C3.1.2 冻结
> 范围：只做安全替换协议。**不包含 C3.1.4 文件级崩溃恢复、C3.1.5 Windows 矩阵。**

## 1. 结论

C3.1.3 已实现：

- 受保护保存必须先拿到 `content-verified` 备份，并在消费审批前 `verify(id)`。
- `rename(target → displaced)` 把当时在 target 的对象整体移走；**不按路径删除用户文件**。
- 被移走对象同时核验 **文件身份 + 内容 Hash + 长度**；任一项不符都不得继续替换。
- 同一文件对象被外部修改（identity 相同、content 不同）返回 `EXTERNAL_CHANGE`，恢复被修改对象，不覆盖。
- 非普通文件（symlink / reparse point / 目录）不做普通文件 link 恢复；保留 displaced，进入 `recovery_required`。
- 新内容通过 `link(temp → target)` no-replace 放置；EEXIST 冲突不覆盖。
- 放置后回读 Hash，并校验 result 身份与 temp 对象一致。
- Version + Receipt 记录 base / displaced / result 身份与 `identity_support`、`backup_evidence`。
- 事务记录 displaced 路径与 result 身份。

未实现：崩溃恢复状态机、启动恢复、Windows 文件系统矩阵。

## 2. 执行顺序

```text
saveWithApproval
  → 备份 prepare（句柄来源）
  → 备份 verify（不盲信 ready）
  → BEGIN IMMEDIATE：消费 Save Approval + 写 saving Intent + ToolCall
  → rename(target → displaced/<tx>-<uuid>/original.bin)
  → lstat(displaced)：非普通文件 → REPLACE_NON_REGULAR，保留证据
  → 采集 displaced 身份、内容 Hash、长度
       identity / contentHash / size 任一不符
         → 普通文件：link(displaced → target) 恢复；EEXIST 则保留 displaced
         → 非普通文件：不恢复，保留 displaced，recovery_required
  → 写 temp（同目录）+ fsync + 记录 temp 身份
  → link(temp → target)
       EEXIST → REPLACE_CONFLICT，外部对象保留
  → 回读 target；校验 Hash 与 result 身份
  → 写 EditionTransaction saved + receipt（三身份）
```

## 3. 错误与状态

| 情况 | 结果 |
|---|---|
| 备份 prepare/verify 失败 | 拒绝替换；Approval 未消费 |
| rename 前 target 被替换成 C | rename 移走 C；身份不符；恢复 C 到 target；`FILE_IDENTITY_CHANGED`；状态 `save_failed` |
| rename 后链接前外部创建 D | `REPLACE_CONFLICT`；D 在 target，base 在 displaced；`recovery_required` |
| 恢复 C 时 target 又被 D 占用 | C 在 displaced、D 在 target；`recovery_required` |
| 放置完成但 Receipt 前失败 | 不报成功；状态 `save_failed`；恢复为 `recovery_required` |
| 回读 Hash 不符 | `SAVE_VERIFY_FAILED`；不报成功 |
| displaced 是目录/symlink/reparse | `REPLACE_NON_REGULAR`；保留 displaced；`recovery_required` |
| identity 相同但内容被改 | `EXTERNAL_CHANGE`；恢复被修改对象；`save_failed` |

## 4. 代码变更

| 文件 | 变更 |
|---|---|
| `src/core/document-service.js` | 受保护保存改用 `_linkAwayReplace`；Receipt 写三身份；保留 legacy atomicReplace |
| `src/core/edit-service.js` | 备份 verify；传 expectedIdentity/identitySupport；事务写 displaced/result；错误状态区分 |
| `tests/replace-protocol.test.mjs`（新增） | 8 个用例 |
| `tests/save-intent.test.mjs` / `tests/helpers/save-crash-child.mjs` | 崩溃钩子改为 before-link / after-placement，语义随协议更新 |
| `tests/recovery-service.test.mjs` | 放置后失败钩子改为 afterPlacement |
| `package.json` | `test:replace` |

## 5. 测试

```text
npm run test:replace   8/8
npm test               389/389
arch:lint              PASS
```

覆盖：

- 正常替换：displaced / result / Receipt 三身份
- rename 前外部替换：C 恢复，不删除
- rename 后外部创建：D 与 base 都保留
- 恢复时 target 再次被占用：C 与 D 都保留
- 放置后 Receipt 前失败：不报成功，恢复 `recovery_required`
- 同一文件对象内容变化：identity 相同也必须拒绝
- displaced 为目录：不尝试普通文件恢复，保留证据
- 源码检查：不存在 `unlink(target)` 路径删除

## 6. 已知限制

1. **崩溃恢复状态机未实现**：进程在 rename 后被杀会留下 target 缺失 + displaced；需要 C3.1.4 的恢复逻辑。
2. **Windows 矩阵未验证**：占用、ACL、长路径、junction、SMB、跨卷。
3. **displaced 目录保留**：当前不自动清理，作为证据；磁盘占用策略留给 C3.1.4。
4. **威胁模型不变**：不对抗恶意同用户进程主动抢占 `.startnight` 内部路径；不引入平台专用实现。
5. `beforeRenameAway` / `beforeLinkTarget` / `beforeRestore` / `afterPlacement` 是测试钩子；生产不传。

## 7. 下一步

C3.1.4：按 v4 崩溃恢复状态机处理 rename 后缺失、restore 中间态、temp 悬挂、Receipt 前崩溃；不进入 C3.1.5。
