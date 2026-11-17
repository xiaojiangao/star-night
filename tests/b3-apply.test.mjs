import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
import { executeResumedToolCall } from '../src/core/resumed-tool-executor.js';

let root = '';
let project = null;
let built = null;
let waits = null;
let issuer = null;
let approvals = null;
let resume = null;
let execution = null;

function context() {
  return built.runtime.createContext({
    runId: 'run-b3-apply',
    traceId: 'trace-b3-apply',
    identity: 'local-user',
    deviceId: 'dev-1',
  });
}

async function proposalWithAcceptance() {
  const ctx = context();
  const opened = await built.runtime.execute('document.open', { path: 'src/A.java' }, { context: ctx });
  const proposed = await built.runtime.execute('document.propose_edit', {
    documentId: opened.data.content.documentId,
    sessionId: opened.data.content.sessionId,
    baseVersionId: opened.data.content.versionId,
    rationale: 'B3 Apply',
    edits: [{ find: 'class A { void x() {} }', replace: 'class A { void y() {} }' }],
  }, { context: ctx });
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

async function pauseApply(proposal) {
  const agent = new AgentRuntime({
    db: project.db,
    projectId: project.projectId,
    toolRuntime: built.runtime,
    waitService: waits,
    processInstanceId: 'proc-b3',
  });
  const provider = new MockToolProvider({
    script: [
      {
        toolCalls: [{
          callId: 'call-b3-apply',
          name: 'document.apply_edit',
          arguments: {
            proposalId: proposal.proposalId,
            proposalHash: proposal.proposalHash,
            acceptedOperationIds: [proposal.operationId],
          },
        }],
      },
      { text: '不应到达。' },
    ],
  });
  const result = await agent.run({
    question: 'B3 Apply',
    provider,
    useTools: true,
    toolBudget: { maxSteps: 2, maxToolCalls: 2 },
  });
  assert.equal(result.agentStatus, 'waiting_approval', result.error?.message);
  return result;
}

function approveAndResume(proposal, result) {
  const wait = waits.get(result.waitId);
  const deviceId = wait.deviceId ?? null;
  const issued = approvals.issueApply({
    waitId: wait.id,
    acceptanceId: proposal.acceptance.id,
    identity: 'local-user',
    deviceId,
    processInstanceId: 'proc-b3',
  });
  const ticket = resume.resumeApproved({
    waitId: wait.id,
    runId: wait.runId,
    approvalId: issued.approval.id,
    token: issued.approval.token,
    modelCallId: wait.modelCallId,
    tool: wait.tool,
    argsHash: wait.argsHash,
    kind: 'apply',
    identity: 'local-user',
    deviceId,
    processInstanceId: 'proc-b3',
  });
  const resumed = resumeAgentToolLoop({
    ticket,
    executionService: execution,
    processInstanceId: 'proc-b3',
  });
  return { wait, issued, ticket, resumed };
}

before(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'startnight-b3-apply-'));
  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(path.join(root, 'src', 'A.java'), 'class A { void x() {} }\n');
  project = openProject(root);
  built = createDocumentToolRuntime({
    db: project.db,
    projectId: project.projectId,
    root,
    enableWriteTools: true,
  });
  waits = createAgentRunWaitService({ db: project.db, projectId: project.projectId });
  issuer = createApprovalIssuer({
    db: project.db,
    projectId: project.projectId,
    reviewAcceptanceService: built.reviewAcceptanceService,
  });
  approvals = createAgentRunApprovalService({
    db: project.db,
    projectId: project.projectId,
    waitService: waits,
    approvalIssuer: issuer,
  });
  resume = createAgentRunResumeService({
    db: project.db,
    projectId: project.projectId,
    waitService: waits,
    approvalService: approvals,
  });
  execution = createAgentRunExecutionService({
    db: project.db,
    projectId: project.projectId,
    waitService: waits,
    approvalService: issuer.service,
  });
});

after(() => {
  if (project) closeProject(project);
  if (root) rmSync(root, { recursive: true, force: true });
});

test('B3-01：Apply 正常审批只写工作副本，不写 target', async () => {
  const proposal = await proposalWithAcceptance();
  const result = await pauseApply(proposal);
  const approved = approveAndResume(proposal, result);
  assert.equal(approved.resumed.status, 'ready_to_execute');

  const executed = await executeResumedToolCall({
    resumed: approved.resumed,
    toolRuntime: built.runtime,
    executionService: execution,
    context: built.runtime.createContext({
      runId: 'run-b3-apply',
      traceId: 'trace-b3-apply',
      identity: 'local-user',
      deviceId: approved.wait.deviceId ?? null,
    }),
    approvalToken: approved.issued.approval.token,
  });
  assert.equal(executed.status, 'succeeded', JSON.stringify(executed.result?.error));
  assert.ok(executed.result.data.content.transactionId);
  assert.equal(executed.execution.status, 'settled');
  assert.equal(readFileSync(path.join(root, 'src', 'A.java'), 'utf8'), 'class A { void x() {} }\n');
  const transaction = project.db.prepare(
    'SELECT status, working_snapshot_path FROM edit_transactions WHERE id = ?',
  ).get(executed.result.data.content.transactionId);
  assert.equal(transaction.status, 'applied');
  assert.equal(existsSync(path.join(root, '.startnight', transaction.working_snapshot_path)), true);
  const call = project.db.prepare(
    "SELECT status FROM tool_calls WHERE tool = 'document.apply_edit' ORDER BY created_at DESC LIMIT 1",
  ).get();
  assert.equal(call.status, 'succeeded');
});

test('B3-02：缺少宿主 Approval token 时不执行 Handler', async () => {
  const proposal = await proposalWithAcceptance();
  const result = await pauseApply(proposal);
  const approved = approveAndResume(proposal, result);
  const before = project.db.prepare('SELECT COUNT(*) AS n FROM edit_transactions').get().n;
  const executed = await executeResumedToolCall({
    resumed: approved.resumed,
    toolRuntime: built.runtime,
    executionService: execution,
    context: built.runtime.createContext({
      runId: 'run-b3-apply',
      traceId: 'trace-b3-apply',
      identity: 'local-user',
      deviceId: approved.wait.deviceId ?? null,
    }),
    approvalToken: '',
  });
  assert.equal(executed.status, 'failed');
  assert.equal(executed.error.code, 'APPROVAL_TOKEN_REQUIRED');
  const after = project.db.prepare('SELECT COUNT(*) AS n FROM edit_transactions').get().n;
  assert.equal(after, before);
});
