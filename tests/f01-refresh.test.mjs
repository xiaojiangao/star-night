import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createServer } from '../src/server.js';
import { findBrowser, launchBrowser, waitFor } from './helpers/browser.mjs';
import { makeDocx, paragraph } from './helpers/docx-fixture.mjs';

let server = null;
let browser = null;
let root = '';
let oldHome;
let skipReason = '';

function listen(httpServer) {
  return new Promise((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(0, '127.0.0.1', () => resolve(httpServer.address().port));
  });
}

function closeServer(httpServer) {
  return new Promise((resolve) => httpServer.close(resolve));
}

function writePdf(file, text) {
  const content = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
  ];
  let body = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(body));
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(body);
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i += 1) {
    body += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  writeFileSync(file, body, 'latin1');
}

const partialDocx = (marker) => makeDocx(
  `${paragraph(`${marker} 合同正文`)}<w:p><w:r><w:drawing/></w:r></w:p>`,
  { extraEntries: [{ name: 'word/media/image1.png', content: 'image' }] },
);
const readyDocx = (marker) => makeDocx(paragraph(`${marker} 合同正文`));

before(async () => {
  const exe = findBrowser();
  if (!exe) {
    skipReason = '未找到 Edge/Chrome，可通过 EDGE_PATH 指定';
    return;
  }
  root = mkdtempSync(path.join(os.tmpdir(), 'startnight-f01-'));
  oldHome = process.env.STARTNIGHT_HOME;
  process.env.STARTNIGHT_HOME = path.join(root, '.startnight-home');
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs/contract.docx'), partialDocx('PARTIAL-ONE'));
  writeFileSync(path.join(root, 'docs/guide.md'), '# Guide\n\nGUIDE-ONE\n');
  writeFileSync(path.join(root, 'docs/notes.txt'), 'TXT-ONE\n');
  writeFileSync(path.join(root, 'docs/data.csv'), 'name,value\nCSV-MARKER,1\n');
  writePdf(path.join(root, 'docs/sample.pdf'), 'PDF-MARKER');

  server = createServer({ watch: false });
  const port = await listen(server);
  browser = await launchBrowser(exe, `http://127.0.0.1:${port}/`);
});

after(async () => {
  if (browser) await browser.close();
  if (server) await closeServer(server);
  if (oldHome === undefined) delete process.env.STARTNIGHT_HOME;
  else process.env.STARTNIGHT_HOME = oldHome;
  if (root) rmSync(root, { recursive: true, force: true });
});

test('F-01：重新读取强制请求，DOCX ready/partial 与多文件类型刷新正确', async (t) => {
  if (!browser) {
    t.skip(skipReason);
    return;
  }
  const { evaluate, errors } = browser;
  const previewText = () => evaluate('document.querySelector("#previewViewport")?.innerText || ""');
  const fileRequests = () => evaluate(`
    performance.getEntriesByType('resource')
      .filter((entry) => entry.name.includes('/api/file')).length
  `);
  const openRow = async (rel) => {
    await waitFor(
      () => evaluate(`[...document.querySelectorAll('#fileTree [data-file]')]
        .some((el) => el.dataset.file === ${JSON.stringify(rel)})`),
      30000,
      100,
    );
    await evaluate(`(() => {
      const row = [...document.querySelectorAll('#fileTree [data-file]')]
        .find((el) => el.dataset.file === ${JSON.stringify(rel)});
      row.click();
      return true;
    })()`);
  };
  const refresh = async () => {
    await evaluate('document.querySelector("button[title=\\"重新读取\\"]").click()');
  };

  await evaluate(`(() => {
    document.querySelector('#projectSwitchBtn').click();
    const input = document.querySelector('#rootInput');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, ${JSON.stringify(root)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await new Promise((resolve) => setTimeout(resolve, 80));
  await evaluate('document.querySelector("#rootOpenBtn").click()');
  await waitFor(
    () => evaluate(`
      (document.querySelector('#statusIndex')?.textContent || '').includes('索引就绪')
      && document.querySelectorAll('#fileTree [data-file]').length >= 5
    `),
    30000,
    150,
  );

  // 1. partial DOCX -> ready DOCX: refresh must fetch and clear the warning.
  await openRow('docs/contract.docx');
  await waitFor(() => evaluate('!!document.querySelector(".docx-preview")'), 15000, 80);
  await waitFor(() => evaluate('!!document.querySelector(".sn-note.sn-bad")'), 10000, 80);
  assert.match(await previewText(), /PARTIAL-ONE/);
  writeFileSync(path.join(root, 'docs/contract.docx'), readyDocx('READY-ONE'));
  const beforeReadyRefresh = await fileRequests();
  await refresh();
  await waitFor(
    () => evaluate('document.querySelector(".docx-preview")?.innerText.includes("READY-ONE")'),
    15000,
    80,
  );
  const afterReadyRefresh = await fileRequests();
  assert.ok(afterReadyRefresh > beforeReadyRefresh, '重新读取必须发起新的 /api/file');
  assert.equal(await evaluate('!!document.querySelector(".sn-note.sn-bad")'), false);

  // 2. ready DOCX -> partial DOCX: refresh must show the partial warning again.
  writeFileSync(path.join(root, 'docs/contract.docx'), partialDocx('PARTIAL-TWO'));
  const beforePartialRefresh = await fileRequests();
  await refresh();
  await waitFor(
    () => evaluate(`
      document.querySelector(".docx-preview")?.innerText.includes("PARTIAL-TWO")
      && !!document.querySelector(".sn-note.sn-bad")
    `),
    15000,
    80,
  );
  assert.ok((await fileRequests()) > beforePartialRefresh);
  assert.match(await evaluate('document.querySelector(".sn-note.sn-bad").innerText'), /部分内容未索引/);

  // 3. Content change on a normal file: refresh syncs the body.
  await openRow('docs/guide.md');
  await waitFor(() => evaluate('document.querySelector("#previewViewport")?.innerText.includes("GUIDE-ONE")'), 10000, 80);
  writeFileSync(path.join(root, 'docs/guide.md'), '# Guide\n\nGUIDE-TWO\n');
  await refresh();
  await waitFor(() => evaluate('document.querySelector("#previewViewport")?.innerText.includes("GUIDE-TWO")'), 15000, 80);

  // 4. Ordinary reopen still hits the cache.
  await openRow('docs/notes.txt');
  await waitFor(() => evaluate('document.querySelector("#previewViewport")?.innerText.includes("TXT-ONE")'), 10000, 80);
  const beforeCachedOpen = await fileRequests();
  await openRow('docs/guide.md');
  await waitFor(() => evaluate('document.querySelector("#previewViewport")?.innerText.includes("GUIDE-TWO")'), 10000, 80);
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(await fileRequests(), beforeCachedOpen, '普通打开不应绕过缓存');

  // 5. PDF / TXT / CSV preview regression.
  await openRow('docs/sample.pdf');
  await waitFor(() => evaluate('document.querySelector("#previewViewport")?.innerText.includes("PDF-MARKER")'), 10000, 80);
  await openRow('docs/data.csv');
  await waitFor(() => evaluate('document.querySelector("#previewViewport")?.innerText.includes("CSV-MARKER")'), 10000, 80);
  await openRow('docs/notes.txt');
  await waitFor(() => evaluate('document.querySelector("#previewViewport")?.innerText.includes("TXT-ONE")'), 10000, 80);

  // 6. Failed refresh keeps the last good preview.
  unlinkSync(path.join(root, 'docs/notes.txt'));
  const beforeFailedRefresh = await fileRequests();
  await refresh();
  await waitFor(() => fileRequests().then((count) => count > beforeFailedRefresh), 10000, 80);
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.match(await previewText(), /TXT-ONE/, '请求失败不应清空已有预览');
  assert.doesNotMatch(await previewText(), /重新读取失败/);

  const unexpectedErrors = errors.filter((error) => !/404|Failed to load resource|api\/file/i.test(error));
  assert.deepEqual(unexpectedErrors, []);
});
