/**
 * Zero-dependency CSV / TSV read & upsert tools.
 * Works immediately in Node 24 without installing any npm package.
 */

import fs from 'node:fs/promises';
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

export function registerCsvTools(registry) {
  registry.register({
    capability: 'csv.read',
    riskLevel: RISK_LEVELS.L0,
    description: '读取 CSV / TSV 文件并返回表头与数据行（零依赖）',
    async run(input, ctx) {
      const capability = 'csv.read';
      const { absPath } = resolveWorkspacePath(ctx.workspaceRoot, input.file);
      const delim = input.file.toLowerCase().endsWith('.tsv') ? '\t' : (input.delimiter || ',');
      const raw = await fs.readFile(absPath, 'utf8');
      const lines = raw.replace(/\r\n/g, '\n').split('\n').filter((l) => l.length > 0);
      const maxRows = Math.min(Number(input.maxRows) || 500, 5000);
      const headers = lines[0] ? parseDelimitedLine(lines[0], delim) : [];
      const rows = lines.slice(1, 1 + maxRows).map((l) => parseDelimitedLine(l, delim));
      return okResult({
        capability,
        data: { headers, rows, totalRows: Math.max(0, lines.length - 1) },
      });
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
