import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createServer } from '../src/server.js';
import {
  findBrowser,
  launchBrowser,
  waitFor,
} from './helpers/browser.mjs';
import { makePdf } from './helpers/pdf.mjs';

const HAS_PDFTOTEXT = spawnSync('pdftotext', ['-v'], {
  windowsHide: true,
  stdio: 'ignore',
}).status === 0;

function cleanupRoot(root) {
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 50, retryDelay: 200 });
  } catch {
    // Windows may still hold a watcher/DB handle after shutdown; temp cleanup
    // is not a product assertion. Tests must not fail on antivirus/handle lag.
  }
}

function makeScaleProject(count = 1000) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-scale-'));
  const families = ['md', 'ts', 'csv', 'txt'];
  for (let index = 0; index < count; index += 1) {
    const isPdf = HAS_PDFTOTEXT && index % 20 === 0;
    const family = isPdf ? 'pdf' : families[index % families.length];
    const dir = path.join(root, 'batch', String(index % 20).padStart(2, '0'));
    mkdirSync(dir, { recursive: true });
    const token = `SCALE_TOKEN_${index}`;
    const file = path.join(dir, `file-${String(index).padStart(4, '0')}.${family}`);
    if (family === 'pdf') {
      writeFileSync(file, makePdf([
        `${token} PDF_SCALE_TOKEN_${index} page one`,
        `${token} PDF_SCALE_TOKEN_${index} page two`,
      ]));
      continue;
    }
    let body;
    if (family === 'md') body = `# 文档 ${index}\n\n${token} 用于规模测试的中文说明。\n`;
    else if (family === 'ts') body = `export const token${index} = '${token}';\n`;
    else if (family === 'csv') body = `name,value\n${token},${index}\n`;
    else body = `${token} 纯文本记录 ${index}\n`;
    writeFileSync(file, body);
  }
  return root;
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, {
    headers: { 'content-type': 'application/json' },
    ...options,
  });
  const data = await response.json().catch(() => ({}));
  return { response, data };
}

async function waitForJob(base, qs, timeoutMs = 30000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const { data } = await requestJson(`${base}/api/index/status?${qs}`);
    if (data.job && data.job.state !== 'running') {
      return { job: data.job, elapsedMs: Date.now() - started };
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('索引任务超时');
}

test('KB-01/02：1000 文件后台索引、取消、覆盖率与单文件增量', async () => {
  const root = makeScaleProject(1000);
  const qs = `root=${encodeURIComponent(root)}`;
  const server = createServer();
  const port = await listen(server);
  const base = `http://127.0.0.1:${port}`;

  try {
    const start = await requestJson(`${base}/api/index`, {
      method: 'POST',
      body: JSON.stringify({ root }),
    });
    assert.equal(start.response.status, 202);
    assert.equal(start.data.job.state, 'running');

    const cancel = await requestJson(`${base}/api/index/cancel`, {
      method: 'POST',
      body: JSON.stringify({ root }),
    });
    assert.equal(cancel.response.status, 200);
    assert.equal(cancel.data.job.state, 'cancelled');

    await requestJson(`${base}/api/index`, {
      method: 'POST',
      body: JSON.stringify({ root }),
    });
    const { job, elapsedMs } = await waitForJob(base, qs, 30000);
    assert.equal(job.state, 'done');
    assert.equal(job.stats.files, 1000);
    assert.equal(job.stats.errors, 0, JSON.stringify(job.stats.errorDetails?.slice(0, 5)));
    assert.ok(elapsedMs < 30000, `索引应在 30s 内完成，实际 ${elapsedMs}ms`);
    assert.ok(job.stats.indexed + job.stats.skipped >= 1000);

    const status = await requestJson(`${base}/api/status?${qs}`);
    assert.equal(status.data.counts.files, 1000);
    assert.equal(status.data.counts.ready, 1000);
    assert.ok(status.data.counts.chunks >= 1000);

    // KB-03: sample citations across the 1000-file project; every citation
    // must point at an existing file, locator and verbatim quote.
    let sampledCitations = 0;
    let resolvedCitations = 0;
    for (let round = 0; round < 20; round += 1) {
      const index = (round * 37) % 1000;
      if (HAS_PDFTOTEXT && index % 20 === 0) continue;
      const token = `SCALE_TOKEN_${index}`;
      const asked = await requestJson(`${base}/api/ask`, {
        method: 'POST',
        body: JSON.stringify({ root, question: `${token} 出现在哪个文件？`, provider: 'mock' }),
      });
      assert.equal(asked.response.status, 200);
      assert.equal(asked.data.verification.status, 'verified', `${token} 未通过验证`);
      assert.ok(asked.data.citations.length >= 1);
      for (const citation of asked.data.citations) {
        sampledCitations += 1;
        const file = await requestJson(
          `${base}/api/file?${qs}&file=${encodeURIComponent(citation.file)}`,
        );
        assert.equal(file.response.status, 200, `引用文件不可读：${citation.file}`);
        const comparable = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
        assert.ok(
          comparable(file.data.content).includes(comparable(citation.quote)),
          `引用 quote 无法在 ${citation.file} 中定位`,
        );
        resolvedCitations += 1;
      }
    }
    assert.ok(sampledCitations >= 20, '引用抽样不足');
    assert.equal(resolvedCitations, sampledCitations, '引用解析率必须为 100%');

    if (HAS_PDFTOTEXT) {
      const pdf = await requestJson(`${base}/api/ask`, {
        method: 'POST',
        body: JSON.stringify({
          root,
          question: 'PDF_SCALE_TOKEN_0 在哪一页？',
          provider: 'mock',
        }),
      });
      assert.equal(pdf.response.status, 200);
      assert.equal(pdf.data.verification.status, 'verified');
      assert.match(pdf.data.answer, /file-0000\.pdf:p\d/);
    }

    const target = path.join(root, 'batch', '04', 'file-0004.md');
    writeFileSync(target, '# 文档 4\n\nUNIQUE_INCREMENTAL_TOKEN 只在修改后出现。\n');
    const before = Date.now();
    await requestJson(`${base}/api/index`, {
      method: 'POST',
      body: JSON.stringify({ root }),
    });
    const incremental = await waitForJob(base, qs, 15000);
    const incrementalMs = Date.now() - before;
    assert.equal(incremental.job.state, 'done');
    assert.equal(incremental.job.stats.files, 1000);
    assert.ok(incremental.job.stats.indexed <= 5, '只应重建被修改的文件');
    assert.ok(incremental.job.stats.skipped >= 995);
    assert.ok(incrementalMs < 5000, `增量索引应在 5s 内可见，实际 ${incrementalMs}ms`);

    const asked = await requestJson(`${base}/api/ask`, {
      method: 'POST',
      body: JSON.stringify({
        root,
        question: 'UNIQUE_INCREMENTAL_TOKEN 出现在哪里？',
        provider: 'mock',
      }),
    });
    assert.equal(asked.response.status, 200);
    assert.equal(asked.data.verification.status, 'verified');
    assert.match(asked.data.answer, /file-0004\.md/);
  } finally {
    await close(server);
    cleanupRoot(root);
  }
});

test('KB-01 UI：1000 文件首次索引时文件树 30s 内可用，界面保持可交互', async (t) => {
  const exe = findBrowser();
  if (!exe) {
    t.skip('未找到 Edge/Chrome，可通过 EDGE_PATH 指定');
    return;
  }

  const root = makeScaleProject(1000);
  const oldHome = process.env.STARTNIGHT_HOME;
  process.env.STARTNIGHT_HOME = path.join(root, '.startnight-home');
  const server = createServer();
  const port = await listen(server);
  const browser = await launchBrowser(exe, `http://127.0.0.1:${port}/`);

  try {
    const { evaluate, errors } = browser;
    const started = Date.now();
    await evaluate(`(() => {
      document.querySelector('#projectSwitchBtn').click();
      document.querySelector('#rootInput').value = ${JSON.stringify(root)};
      document.querySelector('#rootOpenBtn').click();
      return true;
    })()`);

    const themeBefore = await evaluate('document.documentElement.dataset.theme');
    await evaluate('document.querySelector("#themeBtn").click()');
    const themeAfter = await evaluate('document.documentElement.dataset.theme');
    assert.notEqual(themeBefore, themeAfter, '索引期间主题切换应仍然可用');

    await waitFor(
      () => evaluate('document.querySelectorAll("#fileTree [data-file]").length >= 1'),
      30000,
      100,
    );
    const firstRowMs = Date.now() - started;
    assert.ok(firstRowMs < 30000, `文件树首行应在 30s 内出现，实际 ${firstRowMs}ms`);

    await waitFor(
      () => evaluate(`
        (document.querySelector('#statusIndex').textContent || '').includes('索引就绪')
        && document.querySelectorAll('#fileTree [data-file]').length >= 1000
      `),
      30000,
      150,
    );
    const readyMs = Date.now() - started;
    assert.ok(readyMs < 30000, `1000 文件应在 30s 内索引完成，实际 ${readyMs}ms`);
    assert.deepEqual(errors, []);

    // Wait for the worker to fully finish before removing the temp folder:
    // Windows keeps the directory locked while the index worker still owns its
    // SQLite connection.
    const base = `http://127.0.0.1:${port}`;
    const qs = `root=${encodeURIComponent(root)}`;
    await waitFor(async () => {
      const data = await fetch(`${base}/api/index/status?${qs}`).then((response) => response.json());
      return data.job?.state !== 'running';
    }, 30000, 100);
    await new Promise((resolve) => setTimeout(resolve, 600));
  } finally {
    await browser.close();
    await close(server);
    if (oldHome === undefined) delete process.env.STARTNIGHT_HOME;
    else process.env.STARTNIGHT_HOME = oldHome;
    try {
      cleanupRoot(root);
    } catch (err) {
      // Windows can keep a transient handle on a 1000-file fixture. Cleanup is
      // best-effort: the OS temp folder will be reclaimed later.
      console.warn(`临时目录清理失败：${err.code}`);
    }
  }
});
