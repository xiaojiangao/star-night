import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { indexProject } from '../src/core/indexer.js';
import { search } from '../src/core/retrieval.js';

const FIXTURE = [
  ['auth.md', '支付回调使用 HMAC-SHA256 验签，签名放在 X-Signature 头。', '支付回调怎么验签？'],
  ['retry.md', '回调失败后按 1s、5s、30s 退避重试，最多三次。', '回调失败后如何重试？'],
  ['billing.md', '账单在每月 1 日生成，金额按上月用量结算。', '账单什么时候生成？'],
  ['refund.md', '退款审核通过后原路退回，到账时间 3 到 5 个工作日。', '退款多久到账？'],
  ['deploy.md', '生产发布必须经过灰度环境，回滚窗口是 10 分钟。', '生产发布怎么回滚？'],
  ['database.md', '订单表使用 PostgreSQL，主键是雪花 ID。', '订单表用什么数据库？'],
  ['cache.md', '热点数据放在 Redis，默认过期时间 15 分钟。', '缓存默认多久过期？'],
  ['logging.md', '日志统一输出 JSON，保留 30 天，敏感字段脱敏。', '日志保留多久？'],
  ['api.md', '外部 API 限流为每账号每分钟 600 次，超限返回 429。', 'API 限流是多少？'],
  ['security.md', '密钥只能放在环境变量，禁止写入仓库和日志。', '密钥应该放在哪里？'],
];

test('CORE-04：10 个跨文件问题的引用准确率 ≥ 90%', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-acc-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  for (const [file, text] of FIXTURE) {
    writeFileSync(path.join(root, 'docs', file), `# ${file}\n\n${text}\n`);
  }
  const project = openProject(root);
  try {
    indexProject({ db: project.db, projectId: project.projectId, root });
    let hits = 0;
    for (const [file, , question] of FIXTURE) {
      const evidence = search(project.db, {
        query: question,
        projectId: project.projectId,
        limit: 8,
      });
      if (evidence.some((item) => item.file === `docs/${file}`)) hits += 1;
    }
    const accuracy = hits / FIXTURE.length;
    assert.ok(accuracy >= 0.9, `引用准确率 ${(accuracy * 100).toFixed(0)}%，低于 90%`);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
