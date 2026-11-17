import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

function read(rel) {
  return readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
}

test('INT-F04.3：生产 UI 提供独立 Agent 编辑入口并复用 Agent HTTP', () => {
  const app = read('renderer/src/App.tsx');
  const panel = read('renderer/src/AgentEditPanel.tsx');

  assert.ok(app.includes("import AgentEditPanel from './AgentEditPanel'"));
  assert.ok(app.includes('Agent 编辑'));
  assert.ok(app.includes('<AgentEditPanel'));
  assert.ok(app.includes("aiView === 'agent'"));
  assert.ok(app.includes('EditReviewPanel')); // host-direct manual path remains

  for (const endpoint of [
    '/api/agent-tools/run',
    '/api/agent-tools/wait/approve',
    '/api/agent-tools/wait/deny',
  ]) {
    assert.ok(panel.includes(endpoint), `缺少 ${endpoint}`);
  }
  assert.equal(panel.includes('/api/documents/proposals/apply'), false);
  assert.equal(panel.includes('/api/documents/edit-transactions/save'), false);
  assert.ok(panel.includes('Apply 与 Save 是两次独立授权'));
  assert.ok(panel.includes("startnight.agentEdit:"));
  assert.ok(panel.includes('setInterval(tick, 1000)'));
});

test('INT-F04.3：Agent UI 支持 Run/Wait/Proposal/Version/Receipt 状态展示', () => {
  const panel = read('renderer/src/AgentEditPanel.tsx');
  for (const text of [
    'wait.approvalKind',
    'proposal',
    'transaction',
    'Version',
    'Receipt',
    'originRunId',
    'transactionId',
    'run.status',
  ]) {
    assert.ok(panel.includes(text), `Agent UI 缺少 ${text}`);
  }
});
