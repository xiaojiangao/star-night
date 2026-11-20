import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createServer } from '../src/server.js';
import {
  ChangeProposalError,
  createChangeProposalService,
} from '../src/core/change-proposal-service.js';
import { closeProject, openProject } from '../src/core/db.js';
import { indexProject } from '../src/core/indexer.js';

const TOOL_GATEWAY = `export class ToolGateway {
  constructor({ policyEngine }) { this.policyEngine = policyEngine; }
  _decision(tool) { return this.policyEngine.evaluate({ tool }); }
  async execute(tool, args = {}, { approvalId = null } = {}) {
    const decision = this._decision(tool);
    if (decision.policy === 'deny') throw new Error('denied');
    if (decision.policy === 'ask' && !approvalId) throw new Error('approval required');
    return { tool, args };
  }
  approve(id, token) { return { id, token }; }
  deny(id) { return { id, status: 'denied' }; }
  listTools() { return ['file.read', 'file.write']; }
}
export function createToolGateway(options) { return new ToolGateway(options); }
`;

const AGENT_RUNTIME = `import { createToolGateway } from './tool-gateway.js';
export function createAgentRuntime() {
  const gateway = createToolGateway({});
  return { gateway };
}
`;

const SERVER = `import {
  createToolGateway,
} from './core/tool-gateway.js';
import { createAgentRuntime } from './core/agent-runtime.js';
function handleAsk() {
  const agent = createAgentRuntime();
  return agent.gateway.listTools();
}
function handleTools() {
  return createToolGateway({}).listTools();
}
if (url.pathname === '/api/ask') return handleAsk();
if (url.pathname === '/api/tools') return handleTools();
`;

const TEST_FILE = `import { createToolGateway } from '../src/core/tool-gateway.js';
test('gateway', () => { createToolGateway({}); });
`;

function makeProject() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-change-proposal-'));
  mkdirSync(path.join(root, 'src', 'core'), { recursive: true });
  mkdirSync(path.join(root, 'tests'), { recursive: true });
  writeFileSync(path.join(root, 'src', 'core', 'tool-gateway.js'), TOOL_GATEWAY);
  writeFileSync(path.join(root, 'src', 'core', 'agent-runtime.js'), AGENT_RUNTIME);
  writeFileSync(path.join(root, 'src', 'server.js'), SERVER);
  writeFileSync(path.join(root, 'tests', 'tool-gateway.test.js'), TEST_FILE);
  const project = openProject(root);
  indexProject({ db: project.db, projectId: project.projectId, root });
  return { root, project };
}

test('变更提案：生成文件级计划、影响范围、验证方案与审批状态', () => {
  const { root, project } = makeProject();
  try {
    const service = createChangeProposalService({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    const before = readFileSync(path.join(root, 'src', 'core', 'tool-gateway.js'), 'utf8');
    const proposal = service.create({ goal: '调整 ToolGateway 的审批行为' });

    assert.equal(proposal.status, 'draft');
    assert.equal(proposal.target.file, 'src/core/tool-gateway.js');
    assert.equal(proposal.decision.writePerformed, false);
    assert.equal(proposal.decision.approvedMeans, 'plan_only');
    assert.ok(proposal.files.some((item) => item.file === 'src/core/tool-gateway.js' && item.role === 'target'));
    assert.ok(proposal.files.some((item) => item.file === 'src/core/agent-runtime.js'));
    assert.ok(proposal.files.some((item) => item.file === 'src/server.js'));
    assert.ok(proposal.currentState.permissionBoundaries.some((item) => /approval|policy/i.test(item.text)));
    assert.ok(proposal.verificationPlan.some((item) => item.kind === 'test'));
    assert.ok(proposal.verificationPlan.some((item) => item.kind === 'architecture'));
    assert.ok(proposal.verificationPlan.some((item) => item.kind === 'regression'));
    assert.ok(proposal.impact.features.some((item) => item.routes.some((route) => route.path === '/api/ask')));
    assert.equal(proposal.expectedBehavior.diffStatus, 'not_generated');

    assert.throws(
      () => service.approve(proposal.id),
      (err) => err instanceof ChangeProposalError && err.code === 'CHANGE_STATE',
    );
    const reviewed = service.review(proposal.id);
    assert.equal(reviewed.status, 'reviewed');
    const approved = service.approve(proposal.id, { note: '计划通过，暂不执行' });
    assert.equal(approved.status, 'approved');
    assert.equal(approved.decision.note, '计划通过，暂不执行');
    assert.equal(approved.decision.writePerformed, false);
    assert.equal(readFileSync(path.join(root, 'src', 'core', 'tool-gateway.js'), 'utf8'), before);

    const rejected = service.create({ goal: '调整 ToolGateway 的审批行为' });
    service.review(rejected.id);
    assert.equal(service.reject(rejected.id, { note: '范围过大' }).status, 'rejected');
    assert.equal(service.list().length, 2);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('变更提案：无法解析目标时拒绝创建', () => {
  const { root, project } = makeProject();
  try {
    const service = createChangeProposalService({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    assert.throws(
      () => service.create({ goal: '调整不存在的 UnknownModule 行为' }),
      (err) => err instanceof ChangeProposalError && err.code === 'CHANGE_TARGET_NOT_FOUND',
    );
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('变更提案 API：创建、列出、审阅、批准不写文件', async () => {
  const { root, project } = makeProject();
  let server = null;
  try {
    server = createServer({ watch: false });
    const port = await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve(server.address().port));
    });
    const base = `http://127.0.0.1:${port}`;
    const created = await fetch(`${base}/api/change-proposals`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ root, goal: '调整 ToolGateway 的审批行为' }),
    }).then((response) => response.json());
    assert.ok(created.proposal?.id);
    assert.equal(created.proposal.status, 'draft');

    const listed = await fetch(`${base}/api/change-proposals?root=${encodeURIComponent(root)}`)
      .then((response) => response.json());
    assert.equal(listed.proposals.length, 1);

    const reviewed = await fetch(`${base}/api/change-proposals`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ root, action: 'review', id: created.proposal.id }),
    }).then((response) => response.json());
    assert.equal(reviewed.proposal.status, 'reviewed');

    const approved = await fetch(`${base}/api/change-proposals`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        root,
        action: 'approve',
        id: created.proposal.id,
        note: '计划通过',
      }),
    }).then((response) => response.json());
    assert.equal(approved.proposal.status, 'approved');
    assert.equal(approved.proposal.decision.writePerformed, false);
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
