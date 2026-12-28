import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { AgentRuntime } from '../src/core/agent-runtime.js';
import { resumeAgentToolLoop } from '../src/core/agent-tool-loop.js';
import { createAgentRunApprovalService } from '../src/core/agent-run-approval-service.js';
import { createAgentRunExecutionService } from '../src/core/agent-run-execution-service.js';
import { createAgentRunResumeService } from '../src/core/agent-run-resume-service.js';
import { createAgentRunWaitService } from '../src/core/agent-run-wait-service.js';
import { createApprovalIssuer } from '../src/core/approval-issuer.js';
import { closeProject, openProject } from '../src/core/db.js';
import { createDocumentToolRuntime } from '../src/core/document-tool-runtime.js';
import { MockToolProvider } from '../src/core/provider.js';
import { DOCUMENT_TOOL_DEFINITIONS } from '../src/core/tool-catalog-document.js';
import { createToolRegistry } from '../src/core/tool-registry.js';
import { ToolRuntime } from '../src/core/tool-runtime.js';

let root = '';
let project = null;
let built = null;
let runtime = null;
let runSeq = 0;
let waitSeq = 0;

function newWaitService() {
  return createAgentRunWaitService({
    db: project.db,
    projectId: project.projectId,
    idFactory: () => {
      waitSeq += 1;
      return `wait-loop-${waitSeq}`;
    },
  });
}

function approvalIssuer() {
  return createApprovalIssuer({
    db: project.db,
    projectId: project.projectId,
    reviewAcceptanceService: built.reviewAcceptanceService,
  });
}

function approvalHost(waits, issuer) {
  return createAgentRunApprovalService({
    db: project.db,
    projectId: project.projectId,
    waitService: waits,
    approvalIssuer: issuer,
  });
}

function resumeService(waits, approvals) {
  return createAgentRunResumeService({
    db: project.db,
    projectId: project.projectId,
    waitService: waits,
    approvalService: approvals,
  });
}

function executionService(waits, issuer) {
  return createAgentRunExecutionService({
    db: project.db,
    projectId: project.projectId,
    waitService: waits,
    approvalService: issuer.service,
  });
}

function customRuntime(definition, handler, approvalGate, capability) {
  const registry = createToolRegistry();
  registry.register(definition, { handler });
  registry.assertComplete();
  return new ToolRuntime({
    db: project.db,
    projectId: project.projectId,
    root,
    registry,
    allowedTools: [definition.name],
    allowWrite: true,
    approvalGate,
    identity: 'local-user',
    deviceId: 'dev-1',
    contextDefaults: {
      capabilities: [capability],
      scopes: [{ type: 'project', id: project.projectId }],
    },
  });
}

async function proposalWithAcceptance() {
  const context = runtime.createContext({
    runId: 'run-doc-loop',
    traceId: 'trace-doc-loop',
  });
  const opened = await runtime.execute('document.open', { path: 'src/A.java', mode: 'edit' }, { context });
  const proposed = await runtime.execute('document.propose_edit', {
    documentId: opened.data.content.documentId,
    sessionId: opened.data.content.sessionId,
    baseVersionId: opened.data.content.versionId,
    rationale: 'Loop Resume 测试',
    edits: [{ find: 'class A { void x() {} }', replace: 'class A { void y() {} }' }],
  }, { context });
  assert.equal(proposed.status, 'succeeded', proposed.error?.message);
  const proposalId = proposed.data.content.proposalId;
  const operationId = proposed.data.content.operations[0].id;
  built.editService.review(proposalId, {
    decisions: [{ operationId, decision: 'accept' }],
    reviewer: 'local-user',
  });
  const acceptance = built.reviewAcceptanceService.capture({
    proposalId,
    reviewerIdentity: 'local-user',
    deviceId: 'dev-1',
  });
  return {
    proposalId,
    proposalHash: proposed.data.content.proposalHash,
    operationId,
    acceptance,
  };
}

function insertTransaction({ id, proposalId, status = 'preparing' }) {
  const initial = status === 'preparing' ? 'preparing' : 'applied';
  project.db.prepare(`
    INSERT INTO edit_transactions
      (id, proposal_id, document_id, session_id, base_version_id, base_content_hash,
       accepted_operations, working_content_hash, working_snapshot_path, status, created_at)
    VALUES (?, ?, 'doc-loop', 'sess-loop', 'ver-base', 'hash-base',
       '[]', 'hash-working', 'working.bin', ?, ?)
  `).run(id, proposalId, initial, Date.now());
  if (status === 'verified') {
    project.db.prepare("UPDATE edit_transactions SET status = 'verified' WHERE id = ?").run(id);
  }
  if (status === 'applied') {
    // already applied
  }
  return id;
}

async function pauseWith(definition, args, gate, capability, handler) {
  const waits = newWaitService();
  const runSeqBefore = runSeq;
  runSeq += 1;
  const toolRuntime = customRuntime(definition, handler, gate, capability);
  const agent = new AgentRuntime({
    db: project.db,
    projectId: project.projectId,
    toolRuntime,
    waitService: waits,
    processInstanceId: 'proc-loop',
  });
  const provider = new MockToolProvider({
    script: [
      { toolCalls: [{ callId: `call-loop-${runSeq}`, name: definition.name, arguments: args }] },
      { text: '不应到达。' },
    ],
  });
  const result = await agent.run({
    question: '请求写操作',
    provider,
    useTools: true,
    toolBudget: { maxSteps: 2, maxToolCalls: 2 },
  });
  assert.equal(result.agentStatus, 'waiting_approval', result.error?.message);
  assert.ok(result.waitId);
  assert.equal(runSeqBefore + 1, runSeq);
  return { waits, agent, result, toolRuntime };
}

function applyPause(proposal, handler = async () => ({ content: {} })) {
  return pauseWith(
    DOCUMENT_TOOL_DEFINITIONS['document.apply_edit'],
    {
      proposalId: proposal.proposalId,
      proposalHash: proposal.proposalHash,
      acceptedOperationIds: [proposal.operationId],
    },
    async ({ args }) => ({ kind: 'apply', proposalId: args.proposalId }),
    'document.apply',
    handler,
  );
}

function savePause(transactionId, handler = async () => ({ content: {} })) {
  return pauseWith(
    DOCUMENT_TOOL_DEFINITIONS['document.save'],
    {
      transactionId,
      expectedVersionId: 'ver-base',
      contentHash: 'hash-working',
    },
    async ({ args }) => ({ kind: 'save', transactionId: args.transactionId }),
    'document.save',
    handler,
  );
}

function approveAndResume(paused, acceptance, kind = 'apply') {
  const issuer = approvalIssuer();
  const approvals = approvalHost(paused.waits, issuer);
  const resume = resumeService(paused.waits, approvals);
  const wait = paused.waits.get(paused.result.waitId);
  const approval = kind === 'apply'
    ? approvals.issueApply({
      waitId: wait.id,
      acceptanceId: acceptance.id,
      identity: 'local-user',
      deviceId: 'dev-1',
      processInstanceId: 'proc-loop',
    })
    : approvals.issueSave({
      waitId: wait.id,
      identity: 'local-user',
      deviceId: 'dev-1',
      processInstanceId: 'proc-loop',
    });
  const ticket = resume.resumeApproved({
    waitId: wait.id,
    runId: wait.runId,
    approvalId: approval.approval.id,
    token: approval.approval.token,
    modelCallId: wait.modelCallId,
    tool: wait.tool,
    argsHash: wait.argsHash,
    kind,
    identity: 'local-user',
    deviceId: 'dev-1',
    processInstanceId: 'proc-loop',
  });
  return { issuer, approvals, resume, wait, approval, ticket };
}

before(async () => {
  root = mkdtempSync(path.join(os.tmpdir(), 'startnight-loop-resume-'));
  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(path.join(root, 'src', 'A.java'), 'class A { void x() {} }\n');
  project = openProject(root);
  built = createDocumentToolRuntime({
    db: project.db,
    projectId: project.projectId,
    root,
  });
  runtime = built.runtime;
});

after(() => {
  if (project) closeProject(project);
  if (root) rmSync(root, { recursive: true, force: true });
});

test('B2.2.5-01：Apply 暂停 → 宿主审批 → Resume → 执行 Claim，不调用 Handler', async () => {
  const proposal = await proposalWithAcceptance();
  let handlerCalls = 0;
  const paused = await applyPause(proposal, async () => {
    handlerCalls += 1;
    return { content: {} };
  });
  assert.equal(handlerCalls, 0);
  const wait = paused.waits.get(paused.result.waitId);
  assert.equal(wait.status, 'pending');
  assert.equal(wait.approvalKind, 'apply');
  assert.equal(wait.conversation.pendingCall.name, 'document.apply_edit');
  assert.equal(wait.conversation.pendingCall.callId, wait.modelCallId);
  assert.equal(
    project.db.prepare('SELECT COUNT(*) AS n FROM edit_transactions').get().n,
    0,
  );

  const approved = approveAndResume(paused, proposal.acceptance);
  const execution = executionService(paused.waits, approved.issuer);
  const integrated = resumeAgentToolLoop({
    ticket: approved.ticket,
    executionService: execution,
    processInstanceId: 'proc-loop',
  });
  assert.equal(integrated.status, 'ready_to_execute');
  assert.equal(integrated.action, 'execute');
  assert.equal(integrated.execution.status, 'claimed');
  assert.equal(integrated.originalCall.modelCallId, wait.modelCallId);
  assert.equal(integrated.originalCall.tool, wait.tool);
  assert.equal(integrated.originalCall.argsHash, wait.argsHash);
  assert.equal(handlerCalls, 0);
  assert.equal(
    approved.issuer.service.get(approved.approval.approval.id).usedAt,
    null,
  );

  const repeat = resumeAgentToolLoop({
    ticket: approved.ticket,
    executionService: execution,
    processInstanceId: 'proc-loop',
  });
  assert.equal(repeat.status, 'in_progress');
  assert.equal(
    project.db.prepare('SELECT COUNT(*) AS n FROM agent_run_executions').get().n,
    1,
  );
  assert.equal(handlerCalls, 0);
});

test('B2.2.5-02：Denied 票据返回 APPROVAL_DENIED，不建立执行记录', async () => {
  const proposal = await proposalWithAcceptance();
  const paused = await applyPause(proposal);
  const issuer = approvalIssuer();
  const approvals = approvalHost(paused.waits, issuer);
  const resume = resumeService(paused.waits, approvals);
  const wait = paused.waits.get(paused.result.waitId);
  const ticket = resume.resumeDenied({
    waitId: wait.id,
    runId: wait.runId,
    identity: 'local-user',
    deviceId: 'dev-1',
    processInstanceId: 'proc-loop',
  });
  const execution = executionService(paused.waits, issuer);
  const integrated = resumeAgentToolLoop({
    ticket,
    executionService: execution,
    processInstanceId: 'proc-loop',
  });
  assert.equal(integrated.status, 'denied');
  assert.equal(integrated.deniedResult.code, 'APPROVAL_DENIED');
  assert.equal(
    project.db.prepare(
      'SELECT COUNT(*) AS n FROM agent_run_executions WHERE run_id = ?',
    ).get(wait.runId).n,
    0,
  );
});

test('B2.2.5-03：已有 Intent 进入 recovery_required；已有完成证据进入 already_settled', async () => {
  const proposal = await proposalWithAcceptance();
  const paused = await applyPause(proposal);
  const approved = approveAndResume(paused, proposal.acceptance);
  insertTransaction({ id: 'tx-loop-preparing', proposalId: proposal.proposalId, status: 'preparing' });
  const execution = executionService(paused.waits, approved.issuer);
  const recovery = resumeAgentToolLoop({
    ticket: approved.ticket,
    executionService: execution,
    processInstanceId: 'proc-loop',
  });
  assert.equal(recovery.status, 'recovery_required');
  assert.equal(recovery.execution.evidence.recommendedRecovery, 'recoverApply');

  const proposal2 = await proposalWithAcceptance();
  const paused2 = await applyPause(proposal2);
  const approved2 = approveAndResume(paused2, proposal2.acceptance);
  insertTransaction({ id: 'tx-loop-applied', proposalId: proposal2.proposalId, status: 'applied' });
  const execution2 = executionService(paused2.waits, approved2.issuer);
  const settled = resumeAgentToolLoop({
    ticket: approved2.ticket,
    executionService: execution2,
    processInstanceId: 'proc-loop',
  });
  assert.equal(settled.status, 'already_settled');
  assert.equal(settled.execution.status, 'settled');
});

test('B2.2.5-04：Approval 已消费但无 Intent 返回 unknown，不重试', async () => {
  const proposal = await proposalWithAcceptance();
  const paused = await applyPause(proposal);
  const approved = approveAndResume(paused, proposal.acceptance);
  approved.issuer.service.consume({
    approvalId: approved.approval.approval.id,
    token: approved.approval.approval.token,
    kind: 'apply',
    identity: 'local-user',
    deviceId: 'dev-1',
    proposalId: proposal.proposalId,
  });
  const execution = executionService(paused.waits, approved.issuer);
  const integrated = resumeAgentToolLoop({
    ticket: approved.ticket,
    executionService: execution,
    processInstanceId: 'proc-loop',
  });
  assert.equal(integrated.status, 'unknown');
  assert.equal(integrated.execution.status, 'unknown');
  assert.equal(integrated.execution.error, 'APPROVAL_CONSUMED_NO_INTENT');
});

test('B2.2.5-05：Save 暂停 → 独立 Save Approval → Resume → 执行 Claim', async () => {
  const proposal = await proposalWithAcceptance();
  const transactionId = insertTransaction({
    id: 'tx-loop-save',
    proposalId: proposal.proposalId,
    status: 'verified',
  });
  let handlerCalls = 0;
  const paused = await savePause(transactionId, async () => {
    handlerCalls += 1;
    return { content: {} };
  });
  assert.equal(handlerCalls, 0);
  const approved = approveAndResume(paused, proposal.acceptance, 'save');
  const execution = executionService(paused.waits, approved.issuer);
  const integrated = resumeAgentToolLoop({
    ticket: approved.ticket,
    executionService: execution,
    processInstanceId: 'proc-loop',
  });
  assert.equal(integrated.status, 'ready_to_execute');
  assert.equal(integrated.action, 'execute');
  assert.equal(integrated.execution.status, 'claimed');
  assert.equal(integrated.originalCall.tool, 'document.save');
  assert.equal(handlerCalls, 0);
});
