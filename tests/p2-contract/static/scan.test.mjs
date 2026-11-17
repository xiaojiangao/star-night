import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import {
  duplicateReport,
  readText,
  recordCase,
} from '../harness.mjs';

const design = readText('docs/P2_PROVIDER_CONTRACT_DESIGN.md');
const contractDir = path.resolve('tests/p2-contract');

function allFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? allFiles(full) : [full];
  });
}

async function runCase(id, meta, fn) {
  try {
    await fn();
    recordCase(id, 'PASS', meta);
  } catch (error) {
    recordCase(id, 'FAIL', {
      ...meta,
      failure: { code: error?.code ?? null, message: error?.message ?? String(error) },
    });
    throw error;
  }
}

function t(id, name, fn) {
  test(`${id} ${name}`, async () => runCase(id, {
    name,
    verification_level: 'static',
    claim_scope: 'design_contract',
  }, fn));
}

t('P2-C-01', 'Provider surface exposes only model communication methods', () => {
  for (const method of ['generate', 'generateStream', 'generateToolTurn']) {
    assert.match(design, new RegExp(method));
  }
  assert.match(design, /Provider\/Transport 不得：/);
  assert.match(design, /派发 ToolCall 或调用 ToolRuntime\/Handler/);
  assert.match(design, /创建或消费 Approval/);
  assert.match(design, /建立或修改 Execution Claim/);
});

t('P2-C-20', 'test code has no real network calls or credentials', () => {
  const files = allFiles(contractDir).filter((file) => file.endsWith('.mjs'));
  assert.ok(files.length > 0);
  const forbidden = [
    /from ['"]node:http['"]/,
    /from ['"]node:https['"]/,
    /from ['"]node:net['"]/,
    /from ['"]node:dns['"]/,
    /from ['"]node:tls['"]/,
    /\bfetch\s*\(/,
  ];
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    for (const pattern of forbidden) {
      assert.equal(pattern.test(source), false, `${path.relative(contractDir, file)} contains ${pattern}`);
    }
  }
});

t('P2-C-22', 'Adapter reports duplicates, Kernel owns idempotency', () => {
  assert.match(design, /Adapter 只报告“重复原生 ID 候选”/);
  assert.match(design, /Kernel 在本回合 Schema Snapshot 下解析规范工具名/);
  const report = duplicateReport([
    { providerCallId: 'dup', name: 'file.read', arguments: { path: 'A' } },
    { providerCallId: 'dup', name: 'file.read', arguments: { path: 'A' } },
  ]);
  assert.equal(report.duplicates.length, 1);
  assert.equal('payloadHash' in report.duplicates[0], false);
});

t('P2-C-32', 'Locality responsibilities are explicit', () => {
  for (const text of ['ModelRouter', 'EndpointResolver', 'ProviderTransport', 'Kernel', '审计']) {
    assert.match(design, new RegExp(text));
  }
  assert.match(design, /无法证明直连受支持的 loopback Endpoint/);
});

t('P2-C-39', 'persistence locations are Run/Wait/Checkpoint', () => {
  assert.match(design, /Run\/Wait\/Checkpoint/);
  assert.match(design, /恢复时复用，不重新路由/);
  assert.match(design, /Profile 变更不追溯改变既有 Run/);
});
