import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { DocumentService } from '../src/core/document-service.js';
import { EditService } from '../src/core/edit-service.js';
import { createExecutionApprovalService } from '../src/core/execution-approval-service.js';
import { createHostIdentity } from '../src/core/host-identity.js';
import { createReviewAcceptanceService } from '../src/core/review-acceptance-service.js';
import { runInTransaction } from '../src/core/transaction.js';
import { startServer } from '../src/server.js';

const roots = [];

function setup() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-c1-tx-'));
  roots.push(root);
  writeFileSync(path.join(root, 'doc.txt'), 'alpha\nbeta\ngamma\n');
  const project = openProject(root);
  return {
    root,
    project,
    documents: new DocumentService({ db: project.db, projectId: project.projectId, root }),
    edits: null,
  };
}

function servicesFor(project, root) {
  const documents = new DocumentService({ db: project.db, projectId: project.projectId, root });
  const edits = new EditService({
    db: project.db,
    projectId: project.projectId,
    root,
    documentService: documents,
  });
  const reviews = createReviewAcceptanceService({
    db: project.db,
    projectId: project.projectId,
    editService: edits,
  });
  const approvals = createExecutionApprovalService({
    db: project.db,
    projectId: project.projectId,
    reviewAcceptanceService: reviews,
  });
  return { documents, edits, reviews, approvals };
}

function proposalFor(edits, documents) {
  const opened = documents.open({ relPath: 'doc.txt', mode: 'edit' });
  const proposal = edits.createProposal({
    sessionId: opened.session.sessionId,
    rationale: 'C1 transaction test',
    operations: [
      { op: 'replace_text', start: 0, end: 5, before: 'alpha', after: 'ALPHA' },
      { op: 'replace_text', start: 11, end: 16, before: 'gamma', after: 'GAMMA' },
    ],
  });
  return { opened, proposal, a: proposal.operations[0].id, b: proposal.operations[1].id };
}

function cleanup(root) {
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  } catch {
    // best effort
  }
}

test.after(() => {
  for (const root of roots) cleanup(root);
});

test('C1-T1：Acceptance 插入失败时 Review 更新同事务回滚', () => {
  const { root, project } = setup();
  const { documents, edits, reviews } = servicesFor(project, root);
  try {
    const { proposal, a } = proposalFor(edits, documents);
    const duplicateIdFactory = () => 'forced-duplicate-acceptance';
    const seed = createReviewAcceptanceService({
      db: project.db,
      projectId: project.projectId,
      editService: edits,
      idFactory: duplicateIdFactory,
    });
    seed.capture({ proposalId: proposal.proposalId, reviewerIdentity: 'alice' });

    const failing = createReviewAcceptanceService({
      db: project.db,
      projectId: project.projectId,
      editService: edits,
      idFactory: duplicateIdFactory,
    });
    assert.throws(() => runInTransaction(project.db, () => {
      edits.review(proposal.proposalId, {
        reviewer: 'alice',
        decisions: [{ operationId: a, decision: 'accept' }],
      });
      failing.capture({ proposalId: proposal.proposalId, reviewerIdentity: 'alice' });
    }), /UNIQUE|constraint/i);

    const statuses = project.db.prepare(
      'SELECT review_status FROM edit_operations WHERE proposal_id = ? ORDER BY op_index',
    ).all(proposal.proposalId).map((row) => row.review_status);
    assert.deepEqual(statuses, ['pending', 'pending']);
    const proposalRow = project.db.prepare(
      'SELECT status FROM edit_proposals WHERE id = ?',
    ).get(proposal.proposalId);
    assert.equal(proposalRow.status, 'proposed');
    assert.equal(reviews.list(proposal.proposalId).length, 1);
  } finally {
    closeProject(project);
  }
});

test('C1-T2：独立连接重新审阅后，旧 Approval 不能被消费', () => {
  const { root, project } = setup();
  const { documents, edits, reviews, approvals } = servicesFor(project, root);
  let second = null;
  try {
    const { proposal, a, b } = proposalFor(edits, documents);
    edits.review(proposal.proposalId, {
      reviewer: 'alice',
      decisions: [
        { operationId: a, decision: 'accept' },
        { operationId: b, decision: 'accept' },
      ],
    });
    const first = reviews.capture({
      proposalId: proposal.proposalId,
      reviewerIdentity: 'alice',
      deviceId: 'device-a',
    });
    const approval = approvals.issueApply({
      proposalId: proposal.proposalId,
      acceptanceId: first.id,
      identity: 'alice',
      deviceId: 'device-a',
    });

    second = openProject(root);
    const secondServices = servicesFor(second, root);
    runInTransaction(second.db, () => {
      secondServices.edits.review(proposal.proposalId, {
        reviewer: 'alice',
        decisions: [
          { operationId: a, decision: 'reject' },
          { operationId: b, decision: 'accept' },
        ],
      });
      secondServices.reviews.capture({
        proposalId: proposal.proposalId,
        reviewerIdentity: 'alice',
        deviceId: 'device-a',
      });
    });

    assert.throws(() => approvals.consume({
      approvalId: approval.id,
      token: approval.token,
      kind: 'apply',
      identity: 'alice',
      deviceId: 'device-a',
      proposalId: proposal.proposalId,
    }), (error) => error.code === 'APPROVAL_STALE');
  } finally {
    if (second) closeProject(second);
    closeProject(project);
  }
});

test('C1-T3：服务加入外部事务，不重复 BEGIN/COMMIT', () => {
  const { root, project } = setup();
  const { documents, edits, reviews } = servicesFor(project, root);
  try {
    const { proposal, a } = proposalFor(edits, documents);
    const result = runInTransaction(project.db, () => {
      const reviewed = edits.review(proposal.proposalId, {
        reviewer: 'alice',
        decisions: [{ operationId: a, decision: 'accept' }],
      });
      const acceptance = reviews.capture({
        proposalId: proposal.proposalId,
        reviewerIdentity: 'alice',
      });
      return { reviewed, acceptance };
    });
    assert.equal(result.reviewed.operations.find((op) => op.id === a).reviewStatus, 'accepted');
    assert.equal(result.acceptance.proposalId, proposal.proposalId);
    assert.equal(reviews.getCurrent(proposal.proposalId).id, result.acceptance.id);
  } finally {
    closeProject(project);
  }
});

test('C1-T1/T4：HTTP Review + Acceptance 原子回滚，且无 Approval 签发路由', async () => {
  const { root, project } = setup();
  const { documents, edits } = servicesFor(project, root);
  let started = null;
  try {
    const { proposal, a } = proposalFor(edits, documents);
    project.db.exec(`
      CREATE TRIGGER force_acceptance_failure
      BEFORE INSERT ON edit_review_acceptances
      BEGIN
        SELECT RAISE(ABORT, 'forced acceptance failure');
      END;
    `);
    started = await startServer({
      port: 0,
      root,
      watch: false,
      hostIdentity: createHostIdentity({ identity: 'alice', deviceId: 'device-a' }),
    });
    const base = `http://127.0.0.1:${started.port}`;
    const review = await fetch(`${base}/api/documents/proposals/review`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        root,
        proposalId: proposal.proposalId,
        decisions: [{ operationId: a, decision: 'accept' }],
        reviewer: 'attacker',
      }),
    });
    assert.ok(review.status >= 400);
    const pending = project.db.prepare(
      'SELECT review_status FROM edit_operations WHERE proposal_id = ? ORDER BY op_index',
    ).all(proposal.proposalId).map((row) => row.review_status);
    assert.deepEqual(pending, ['pending', 'pending']);
    const proposalRow = project.db.prepare(
      'SELECT status FROM edit_proposals WHERE id = ?',
    ).get(proposal.proposalId);
    assert.equal(proposalRow.status, 'proposed');

    const approvalRoute = await fetch(`${base}/api/documents/approvals`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'apply' }),
    });
    assert.equal(approvalRoute.status, 404);
  } finally {
    project.db.exec('DROP TRIGGER IF EXISTS force_acceptance_failure');
    if (started) await started.shutdown();
    closeProject(project);
  }
});
