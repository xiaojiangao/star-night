/**
 * Zero-dependency CSV / TSV read & upsert tools.
 * Works immediately in Node 24 without installing any npm package.
 */

import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { ERROR_CODES, RISK_LEVELS, errResult, okResult } from './contract.js';
import { createFileBackup, resolveWorkspacePath, writeFileAtomic } from './atomic-io.js';

function parseDelimitedLine(line, delim) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delim && !inQuotes) {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

function escapeCell(value, delim) {
  const str = String(value ?? '');
  if (str.includes(delim) || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/** Shared CSV reader for the adapter registry and production ToolRuntime. */
export async function readCsvFile(input = {}, ctx = {}) {
  const file = typeof input.path === 'string' ? input.path : input.file;
  if (typeof file !== 'string' || !file.trim()) {
    throw Object.assign(new Error('CSV 文件路径不能为空。'), { code: ERROR_CODES.E_INVALID_INPUT });
  }
  if (typeof ctx.workspaceRoot !== 'string' || !ctx.workspaceRoot) {
    throw new Error('CSV reader requires a project workspace root.');
  }
  const { absPath, relPath } = resolveWorkspacePath(ctx.workspaceRoot, file);
  const delim = file.toLowerCase().endsWith('.tsv') ? '\t' : (input.delimiter || ',');
  if (typeof delim !== 'string' || delim.length !== 1) {
    throw Object.assign(new Error('CSV 分隔符必须是单个字符。'), { code: ERROR_CODES.E_INVALID_INPUT });
  }
  const raw = await fs.readFile(absPath, { encoding: 'utf8', signal: ctx.signal });
  const lines = raw.replace(/\r\n/g, '\n').split('\n').filter((line) => line.length > 0);
  const maxRows = Math.min(Math.max(1, Number(input.maxRows) || 500), 5000);
  const headers = lines[0] ? parseDelimitedLine(lines[0], delim) : [];
  const totalRows = Math.max(0, lines.length - 1);
  const rows = lines.slice(1, 1 + maxRows).map((line) => parseDelimitedLine(line, delim));
  return {
    path: relPath, headers, rows, totalRows, truncated: totalRows > rows.length,
    contentHash: `sha256:${createHash('sha256').update(raw, 'utf8').digest('hex')}`,
  };
}

export function registerCsvTools(registry) {
  registry.register({
    capability: 'csv.read',
    riskLevel: RISK_LEVELS.L0,
    description: '读取 CSV / TSV 文件并返回表头与数据行（零依赖）',
    async run(input, ctx) {
      const capability = 'csv.read';
      const data = await readCsvFile(input, ctx);
      return okResult({ capability, data });
    },
  });

  registry.register({
    capability: 'csv.upsert_rows',
    riskLevel: RISK_LEVELS.L1,
    description: '按主键更新或追加 CSV / TSV 行（写前备份并原子落盘，零依赖）',
    async run(input, ctx) {
      const capability = 'csv.upsert_rows';
      const { absPath, relPath } = resolveWorkspacePath(ctx.workspaceRoot, input.file);
      const delim = input.file.toLowerCase().endsWith('.tsv') ? '\t' : (input.delimiter || ',');
      const raw = await fs.readFile(absPath, 'utf8');
      const lines = raw.replace(/\r\n/g, '\n').split('\n').filter((l) => l.length > 0);
      if (!lines.length) {
        return errResult({
          capability,
          code: ERROR_CODES.E_INVALID_INPUT,
          message: 'CSV 文件缺少表头行',
        });
      }

      const headers = parseDelimitedLine(lines[0], delim);
      const keyIdx = headers.indexOf(input.keyColumn);
      if (keyIdx < 0) {
        return errResult({
          capability,
          code: ERROR_CODES.E_INVALID_INPUT,
          message: `未找到主键列：${input.keyColumn}`,
        });
      }

      const rows = lines.slice(1).map((l) => parseDelimitedLine(l, delim));
      const rowIndexByKey = new Map();
      rows.forEach((r, idx) => {
        if (r[keyIdx]) rowIndexByKey.set(r[keyIdx], idx);
      });

      let inserted = 0;
      let updated = 0;
      for (const item of Array.isArray(input.rows) ? input.rows : []) {
        const key = String(item[input.keyColumn] ?? '');
        if (!key) continue;
        if (rowIndexByKey.has(key)) {
          const target = rows[rowIndexByKey.get(key)];
          headers.forEach((h, i) => {
            if (Object.prototype.hasOwnProperty.call(item, h)) {
              target[i] = String(item[h] ?? '');
            }
          });
          updated += 1;
        } else {
          rows.push(headers.map((h) => String(item[h] ?? '')));
          rowIndexByKey.set(key, rows.length - 1);
          inserted += 1;
        }
      }

      const content = [headers, ...rows]
        .map((r) => r.map((c) => escapeCell(c, delim)).join(delim))
        .join('\n') + '\n';

      const backup = ctx.backupFn
        ? await ctx.backupFn(absPath)
        : await createFileBackup(absPath, ctx.backupDir);
      await writeFileAtomic(absPath, content);

      return okResult({
        capability,
        backupId: backup?.backupId,
        changedFiles: [{ path: relPath, summary: `新增 ${inserted} 行、更新 ${updated} 行` }],
        data: { inserted, updated },
      });
    },
  });
}
