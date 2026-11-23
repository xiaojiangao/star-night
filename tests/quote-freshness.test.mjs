import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createServer } from '../src/server.js';
import { makeDocx, paragraph, table } from './helpers/docx-fixture.mjs';
import { makeXlsx } from './helpers/xlsx-fixture.mjs';
import { makePptx } from './helpers/pptx-fixture.mjs';

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

test('Office 选中内容：引号与跨块选择通过 freshness 校验', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-quote-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  const docxPath = path.join(root, 'docs', 'quote.docx');
  writeFileSync(docxPath, makeDocx([
    paragraph('支付回调使用 "X-Signature" 头。'),
    paragraph('第二段用于跨块选择。'),
  ].join('')));
  const xlsxPath = path.join(root, 'docs', 'quote.xlsx');
  writeFileSync(xlsxPath, makeXlsx({
    sharedStrings: ['项目', '金额 "Q4" 预算'],
    sheets: [{ name: '预算', rows: '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>' }],
  }));
  writeFileSync(path.join(root, 'docs', 'table.docx'), makeDocx(
    table([['合同主体', '付款条款']]),
  ));
  writeFileSync(path.join(root, 'docs', 'table.pptx'), makePptx({
    slides: [{ title: '表格', table: [['甲方名称', '乙方名称']] }],
  }));

  const oldHome = process.env.STARTNIGHT_HOME;
  process.env.STARTNIGHT_HOME = path.join(root, '.startnight-home');
  const server = createServer({ watch: false });
  const port = await listen(server);
  const base = `http://127.0.0.1:${port}`;
  try {
    await fetch(`${base}/api/index`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ root }),
    });
    for (let i = 0; i < 200; i += 1) {
      const status = await fetch(
        `${base}/api/index/status?root=${encodeURIComponent(root)}`,
      ).then((response) => response.json());
      const job = status.job || status;
      if (job.state && !['running', 'queued'].includes(job.state)) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }

    const ask = async (file, text) => {
      const absolute = path.join(root, file);
      const stat = statSync(absolute);
      const hash = createHash('sha256').update(readFileSync(absolute)).digest('hex');
      return fetch(`${base}/api/ask`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          root,
          question: '这段写了什么？',
          provider: 'mock',
          quote: { file, text, hash, mtime: Math.floor(stat.mtimeMs), size: stat.size },
        }),
      });
    };

    const freshDocx = await ask(
      'docs/quote.docx',
      '支付回调使用 "X-Signature" 头。\n第二段用于跨块选择。',
    );
    assert.equal(freshDocx.status, 200);
    assert.equal((await ask('docs/quote.docx', 'NOT IN DOCX')).status, 409);
    assert.equal((await ask('docs/quote.xlsx', '金额 "Q4" 预算')).status, 200);
    assert.equal((await ask('docs/table.docx', '合同主体 付款条款')).status, 200);
    assert.equal((await ask('docs/table.pptx', '甲方名称 乙方名称')).status, 200);
  } finally {
    await server.shutdown();
    if (oldHome === undefined) delete process.env.STARTNIGHT_HOME;
    else process.env.STARTNIGHT_HOME = oldHome;
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
