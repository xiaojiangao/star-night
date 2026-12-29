/**
 * Workspace-safe filesystem tool adapter.
 * Every operation enforces `resolveWorkspacePath`.
 * `fs.delete_file` is always L3 (requires explicit confirmation even in auto mode).
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { ERROR_CODES, RISK_LEVELS, errResult, okResult } from './contract.js';
import { createFileBackup, resolveWorkspacePath, writeFileAtomic } from './atomic-io.js';

const SKIP_DIRS = new Set(['node_modules', '.git', '.startnight-backups', 'dist', 'build']);

export function registerFsTools(registry) {
  registry.register({
    capability: 'fs.list_dir',
    riskLevel: RISK_LEVELS.L0,
    description: '列出工作区目录内容（支持可选深度过滤）',
    async run(input, ctx) {
      const capability = 'fs.list_dir';
      const { absPath, relPath } = resolveWorkspacePath(ctx.workspaceRoot, input.dir || '.');
      const entries = await fs.readdir(absPath, { withFileTypes: true });
      const items = entries
        .filter((e) => !SKIP_DIRS.has(e.name))
        .map((e) => ({
          name: e.name,
          path: relPath === '' || relPath === '.' ? e.name : `${relPath}/${e.name}`,
          isDir: e.isDirectory(),
        }));
      return okResult({ capability, data: { dir: relPath || '.', items } });
    },
  });

  registry.register({
    capability: 'fs.read_text',
    riskLevel: RISK_LEVELS.L0,
    description: '读取工作区内文本或代码文件（支持行号切片）',
    async run(input, ctx) {
      const capability = 'fs.read_text';
      const { absPath, relPath } = resolveWorkspacePath(ctx.workspaceRoot, input.file);
      const raw = await fs.readFile(absPath, 'utf8');
      const lines = raw.replace(/\r\n/g, '\n').split('\n');
      const start = Math.max(1, Number(input.startLine) || 1);
      const end = Math.min(lines.length, Number(input.endLine) || Math.min(lines.length, start + 399));
      return okResult({
        capability,
        data: {
          file: relPath,
          startLine: start,
          endLine: end,
          totalLines: lines.length,
          content: lines.slice(start - 1, end).join('\n'),
        },
      });
    },
  });

  registry.register({
    capability: 'fs.write_text',
    riskLevel: RISK_LEVELS.L1,
    description: '写入工作区内文本或代码文件（写前自动备份并原子落盘）',
    async run(input, ctx) {
      const capability = 'fs.write_text';
      const { absPath, relPath } = resolveWorkspacePath(ctx.workspaceRoot, input.file);
      const backup = ctx.backupFn
        ? await ctx.backupFn(absPath)
        : await createFileBackup(absPath, ctx.backupDir);
      await writeFileAtomic(absPath, String(input.content ?? ''));
      return okResult({
        capability,
        backupId: backup?.backupId,
        changedFiles: [{ path: relPath, summary: `写入 ${String(input.content ?? '').length} 字符` }],
        data: { file: relPath },
      });
    },
  });

  registry.register({
    capability: 'fs.search_text',
    riskLevel: RISK_LEVELS.L0,
    description: '在工作区文本文件中快速检索关键词（跳过 node_modules / .git）',
    async run(input, ctx) {
      const capability = 'fs.search_text';
      const query = String(input.query || '').trim();
      if (!query) {
        return errResult({ capability, code: ERROR_CODES.E_INVALID_INPUT, message: '缺少搜索关键词' });
      }
      const { absPath } = resolveWorkspacePath(ctx.workspaceRoot, input.dir || '.');
      const maxHits = Math.min(Number(input.maxHits) || 50, 200);
      const hits = [];

      async function walk(dir) {
        if (hits.length >= maxHits) return;
        const entries = await fs.readdir(dir, { withFileTypes: true });
        for (const e of entries) {
          if (hits.length >= maxHits) break;
          if (SKIP_DIRS.has(e.name)) continue;
          const full = path.join(dir, e.name);
          if (e.isDirectory()) {
            await walk(full);
          } else if (e.isFile()) {
            try {
              const stat = await fs.stat(full);
              if (stat.size > 1_000_000) continue;
              const text = await fs.readFile(full, 'utf8');
              const lines = text.split(/\r?\n/);
              for (let i = 0; i < lines.length; i += 1) {
                if (lines[i].includes(query)) {
                  hits.push({
                    file: path.relative(ctx.workspaceRoot, full).replace(/\\/g, '/'),
                    line: i + 1,
                    preview: lines[i].trim().slice(0, 200),
                  });
                  if (hits.length >= maxHits) break;
                }
              }
            } catch {
              // ignore binary/unreadable files
            }
          }
        }
      }

      await walk(absPath);
      return okResult({ capability, data: { query, hits } });
    },
  });

  registry.register({
    capability: 'fs.move_copy',
    riskLevel: RISK_LEVELS.L1,
    description: '在工作区内移动或复制文件',
    async run(input, ctx) {
      const capability = 'fs.move_copy';
      const src = resolveWorkspacePath(ctx.workspaceRoot, input.from);
      const dst = resolveWorkspacePath(ctx.workspaceRoot, input.to);
      await fs.mkdir(path.dirname(dst.absPath), { recursive: true });
      const backup = ctx.backupFn
        ? await ctx.backupFn(dst.absPath)
        : await createFileBackup(dst.absPath, ctx.backupDir);

      if (input.mode === 'move') {
        await fs.rename(src.absPath, dst.absPath);
      } else {
        await fs.copyFile(src.absPath, dst.absPath);
      }
      return okResult({
        capability,
        backupId: backup?.backupId,
        changedFiles: [{ path: dst.relPath, summary: `${input.mode === 'move' ? '移动' : '复制'}自 ${src.relPath}` }],
        data: { from: src.relPath, to: dst.relPath, mode: input.mode || 'copy' },
      });
    },
  });

  registry.register({
    capability: 'fs.delete_file',
    riskLevel: RISK_LEVELS.L3,
    description: '永久删除工作区文件（硬护栏：任何模式下都必须手动确认）',
    async run(input, ctx) {
      const capability = 'fs.delete_file';
      const target = resolveWorkspacePath(ctx.workspaceRoot, input.file);
      const backup = ctx.backupFn
        ? await ctx.backupFn(target.absPath)
        : await createFileBackup(target.absPath, ctx.backupDir);
      await fs.unlink(target.absPath);
      return okResult({
        capability,
        backupId: backup?.backupId,
        changedFiles: [{ path: target.relPath, summary: '已删除文件' }],
        data: { deleted: target.relPath },
      });
    },
  });
}
