import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { indexProject } from '../src/core/indexer.js';
import { createMemoryService } from '../src/core/memory-service.js';
import { MockProvider } from '../src/core/provider.js';
import { ask } from '../src/core/runtime.js';
import { exportProject, renderProjectMarkdown } from '../src/core/transfer-service.js';

test('M4：导出 Markdown 可直接打开，包含规则/记忆/会话/文档且不含绝对路径', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-export-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  mkdirSync(path.join(root, '.startnight'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'auth.md'), '# 鉴权\n\n支付回调使用 HMAC-SHA256 验签。\n');
  writeFileSync(path.join(root, '.startnight', 'rules.md'), '统一中文回答。\n');
  const project = openProject(root);
  try {
    indexProject({ db: project.db, projectId: project.projectId, root });
    const memory = createMemoryService({ db: project.db, projectId: project.projectId });
    const item = memory.propose({
      content: '支付回调统一使用 HMAC-SHA256。',
      type: 'decision',
      memKey: '支付回调验签',
    });
    memory.activate(item.memory.id);
    await ask({
      db: project.db,
      projectId: project.projectId,
      question: '支付回调怎么验签？',
      provider: new MockProvider(),
      model: 'mock',
    });

    const pkg = exportProject({
      db: project.db,
      projectId: project.projectId,
      root,
      includeRuns: true,
    });
    const markdown = renderProjectMarkdown(pkg);
    assert.match(markdown, /^# StartNight 导出：/);
    assert.match(markdown, /统一中文回答/);
    assert.match(markdown, /支付回调统一使用 HMAC-SHA256/);
    assert.match(markdown, /## 最近会话/);
    assert.match(markdown, /## 文档清单/);
    assert.match(markdown, /docs\/auth\.md/);
    assert.doesNotMatch(markdown, new RegExp(root.replace(/\\/g, '\\\\')));
    assert.ok(markdown.includes('\n'));

    // 模拟任意编辑器打开：按 UTF-8 重新读取后内容一致。
    const reopened = Buffer.from(markdown, 'utf8').toString('utf8');
    assert.equal(reopened, markdown);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
