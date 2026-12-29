import test, { after } from 'node:test';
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

import { closeProject, openProject } from '../src/core/db.js';
import { DocumentService } from '../src/core/document-service.js';
import { EditService } from '../src/core/edit-service.js';
import {
  ExecutionApprovalError,
  createExecutionApprovalService,
} from '../src/core/execution-approval-service.js';
import { createHostIdentity } from '../src/core/host-identity.js';
import {
  ReviewAcceptanceError,
  acceptedOperationsHash,
  createReviewAcceptanceService,
} from '../src/core/review-acceptance-service.js';
import { startServer } from '../src/server.js';

const roots = [];

function setup(content = 'alpha\nbeta\ngamma\n') {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-c1-'));
  roots.push(root);
  writeFileSync(path.join(root, 'doc.txt'), content);
  const project = openProject(root);
  const documents = new DocumentService({
    db: project.db,
    projectId: project.projectId,
    root,
  });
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
  return { root, project, documents, edits, reviews, approvals };
}

function cleanup(root) {
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  } catch {
    // best effort cleanup
  }
}

test.after(() => {
  for (const root of roots) cleanup(root);
});

function reviewedProposal({ decisions = null } = {}) {
  const fixture = setup();
  const opened = fixture.documents.open({ relPath: 'doc.txt', mode: 'edit' });
  const proposal = fixture.edits.createProposal({
    sessionId: opened.session.sessionId,
    rationale: 'C1 review acceptance test',
    operations: [
      { op: 'replace_text', start: 0, end: 5, before: 'alpha', after: 'ALPHA' },
      { op: 'replace_text', start: 6, end: 10, before: 'beta', after: 'BETA' },
      { op: 'replace_text', start: 11, end: 16, before: 'gamma', after: 'GAMMA' },
    ],
  });
  const [a, b, c] = proposal.operations.map((operation) => operation.id);
  const accepted = decisions ?? [
    { operationId: a, decision: 'accept' },
    { operationId: b, decision: 'reject' },
    { operationId: c, decision: 'accept' },
  ];
  fixture.edits.review(proposal.proposalId, { reviewer: 'service-test', decisions: accepted });
  return { ...fixture, opened, proposal, a, b, c };
}

function assertReviewCode(fn, code) {
  assert.throws(fn, (error) => error instanceof ReviewAcceptanceError && error.code === code);
}

function assertApprovalCode(fn, code) {
  assert.throws(fn, (error) => error instanceof ExecutionApprovalError && error.code === code);
}

test('C1-01：Review Acceptance 是追加式事实，Hash 只覆盖 proposal + 接受操作', () => {
  const { project, reviews, proposal, a, c } = reviewedProposal();
  try {
    const acceptance = reviews.capture({
      proposalId: proposal.proposalId,
      reviewerIdentity: 'alice',
      deviceId: 'device-a',
    });
    assert.equal(acceptance.proposalId, proposal.proposalId);
    assert.deepEqual(acceptance.acceptedOperationIds, [a, c].sort());
    assert.equal(
      acceptance.acceptedOperationsHash,
      acceptedOperationsHash(proposal.proposalHash, [a, c]),
    );
    assert.deepEqual(reviews.getCurrent(proposal.proposalId), acceptance);
    assert.equal(reviews.assertCurrent({
      acceptanceId: acceptance.id,
      proposalId: proposal.proposalId,
    }).acceptance.id, acceptance.id);

    const audit = project.db.prepare(
      "SELECT payload FROM audit_log WHERE project_id = ? AND action = 'document.review.accepted' ORDER BY seq DESC LIMIT 1",
    ).get(project.projectId);
    const body = JSON.parse(audit.payload);
    assert.equal(body.payload.acceptanceId, acceptance.id);
    assert.equal(body.payload.reviewerIdentity, 'alice');
  } finally {
    closeProject(project);
  }
});

test('C1-02：重新审阅新增 Acceptance，旧 Acceptance 保留但不再有效', () => {
  const { project, edits, reviews, proposal, a, b } = reviewedProposal();
  try {
    const first = reviews.capture({
      proposalId: proposal.proposalId,
      reviewerIdentity: 'alice',
      deviceId: 'device-a',
    });
    edits.review(proposal.proposalId, {
      reviewer: 'service-test',
      decisions: [
        { operationId: a, decision: 'reject' },
        { operationId: b, decision: 'accept' },
      ],
    });
    const second = reviews.capture({
      proposalId: proposal.proposalId,
      reviewerIdentity: 'alice',
      deviceId: 'device-a',
    });
    assert.notEqual(first.id, second.id);
    assert.equal(second.supersedesAcceptanceId, first.id);
    assert.equal(reviews.getCurrent(proposal.proposalId).id, second.id);
    assert.equal(reviews.list(proposal.proposalId).length, 2);
    assertReviewCode(() => reviews.assertCurrent({
      acceptanceId: first.id,
      proposalId: proposal.proposalId,
    }), 'ACCEPTANCE_SUPERSEDED');
  } finally {
    closeProject(project);
  }
});

test('C1-02：身份/时间不进入内容 Hash；Acceptance 表不可更新或删除', () => {
  const { project, reviews, proposal } = reviewedProposal();
  try {
    const first = reviews.capture({
      proposalId: proposal.proposalId,
      reviewerIdentity: 'alice',
      deviceId: 'device-a',
    });
    const second = reviews.capture({
      proposalId: proposal.proposalId,
      reviewerIdentity: 'bob',
      deviceId: 'device-b',
    });
    assert.equal(first.acceptedOperationsHash, second.acceptedOperationsHash);
    assert.throws(
      () => project.db.prepare('UPDATE edit_review_acceptances SET reviewer_identity = ? WHERE id = ?')
        .run('mallory', first.id),
      /append-only/,
    );
    assert.throws(
      () => project.db.prepare('DELETE FROM edit_review_acceptances WHERE id = ?').run(first.id),
      /append-only/,
    );
    assert.equal(reviews.get(first.id).reviewerIdentity, 'alice');
  } finally {
    closeProject(project);
  }
});

test('C1-03：Apply Approval 一次性消费，数据库不存明文 token', () => {
  const { project, reviews, approvals, proposal } = reviewedProposal();
  try {
    const acceptance = reviews.capture({
      proposalId: proposal.proposalId,
      reviewerIdentity: 'alice',
      deviceId: 'device-a',
    });
    const approval = approvals.issueApply({
      proposalId: proposal.proposalId,
      acceptanceId: acceptance.id,
      identity: 'alice',
      deviceId: 'device-a',
    });
    assert.ok(approval.token);
    const row = project.db.prepare(
      'SELECT * FROM execution_approvals WHERE id = ?',
    ).get(approval.id);
    assert.notEqual(row.token_hash, approval.token);
    assert.equal(Object.prototype.hasOwnProperty.call(row, 'token'), false);
    assert.equal(Object.values(row).includes(approval.token), false);

    const consumed = approvals.consume({
      approvalId: approval.id,
      token: approval.token,
      kind: 'apply',
      identity: 'alice',
      deviceId: 'device-a',
      proposalId: proposal.proposalId,
      proposalHash: approval.proposalHash,
      acceptedOperationsHash: approval.acceptedOperationsHash,
      expectedVersionId: approval.expectedVersionId,
      callId: 'call-apply-1',
    });
    assert.equal(consumed.usedCallId, 'call-apply-1');
    const rowAfter = project.db.prepare(
      'SELECT used_at, used_call_id FROM execution_approvals WHERE id = ?',
    ).get(approval.id);
    assert.ok(rowAfter.used_at);
    assert.equal(rowAfter.used_call_id, 'call-apply-1');
    assertApprovalCode(() => approvals.consume({
      approvalId: approval.id,
      token: approval.token,
      kind: 'apply',
      identity: 'alice',
      deviceId: 'device-a',
      proposalId: proposal.proposalId,
    }), 'APPROVAL_USED');
  } finally {
    closeProject(project);
  }
});

test('C1-04：Apply 与 Save 授权不能互相复用', () => {
  const { project, reviews, approvals, edits, proposal, opened, a } = reviewedProposal();
  try {
    const acceptance = reviews.capture({
      proposalId: proposal.proposalId,
      reviewerIdentity: 'alice',
    });
    const applyApproval = approvals.issueApply({
      proposalId: proposal.proposalId,
      acceptanceId: acceptance.id,
      identity: 'alice',
    });
    assertApprovalCode(() => approvals.consume({
      approvalId: applyApproval.id,
      token: applyApproval.token,
      kind: 'save',
      identity: 'alice',
      transactionId: 'not-a-transaction',
    }), 'APPROVAL_KIND');

    const applied = edits.applyUnapproved(proposal.proposalId);
    edits.verify(applied.transaction.transactionId);
    const saveApproval = approvals.issueSave({
      transactionId: applied.transaction.transactionId,
      identity: 'alice',
    });
    assertApprovalCode(() => approvals.consume({
      approvalId: saveApproval.id,
      token: saveApproval.token,
      kind: 'apply',
      identity: 'alice',
      proposalId: proposal.proposalId,
    }), 'APPROVAL_KIND');

    const second = reviewedProposal();
    try {
      const unverified = second.edits.applyUnapproved(second.proposal.proposalId);
      assertApprovalCode(() => second.approvals.issueSave({
        transactionId: unverified.transaction.transactionId,
        identity: 'alice',
      }), 'TRANSACTION_NOT_VERIFIED');
    } finally {
      closeProject(second.project);
    }
    assert.ok(opened.session.sessionId);
    assert.ok(a);
  } finally {
    closeProject(project);
  }
});

test('C1-04：身份、设备、项目、过期、撤销均不能绕过', () => {
  const { project, reviews, approvals, proposal } = reviewedProposal();
  try {
    const acceptance = reviews.capture({
      proposalId: proposal.proposalId,
      reviewerIdentity: 'alice',
      deviceId: 'device-a',
    });
    const approval = approvals.issueApply({
      proposalId: proposal.proposalId,
      acceptanceId: acceptance.id,
      identity: 'alice',
      deviceId: 'device-a',
    });
    assertApprovalCode(() => approvals.consume({
      approvalId: approval.id,
      token: approval.token,
      kind: 'apply',
      identity: 'bob',
      deviceId: 'device-a',
      proposalId: proposal.proposalId,
    }), 'APPROVAL_IDENTITY');
    assertApprovalCode(() => approvals.consume({
      approvalId: approval.id,
      token: approval.token,
      kind: 'apply',
      identity: 'alice',
      deviceId: 'device-b',
      proposalId: proposal.proposalId,
    }), 'APPROVAL_DEVICE');
    approvals.revoke({ approvalId: approval.id, identity: 'alice', deviceId: 'device-a' });
    assertApprovalCode(() => approvals.consume({
      approvalId: approval.id,
      token: approval.token,
      kind: 'apply',
      identity: 'alice',
      deviceId: 'device-a',
      proposalId: proposal.proposalId,
    }), 'APPROVAL_REVOKED');
  } finally {
    closeProject(project);
  }
});

test('C1-04：过期与跨项目拒绝', () => {
  const { project, reviews, proposal } = reviewedProposal();
  const other = setup('one\ntwo\n');
  try {
    let clock = 1000;
    const timed = createExecutionApprovalService({
      db: project.db,
      projectId: project.projectId,
      reviewAcceptanceService: reviews,
      now: () => clock,
    });
    const acceptance = reviews.capture({
      proposalId: proposal.proposalId,
      reviewerIdentity: 'alice',
    });
    const approval = timed.issueApply({
      proposalId: proposal.proposalId,
      acceptanceId: acceptance.id,
      identity: 'alice',
      ttlMs: 10,
    });
    clock = 1011;
    assertApprovalCode(() => timed.consume({
      approvalId: approval.id,
      token: approval.token,
      kind: 'apply',
      identity: 'alice',
      proposalId: proposal.proposalId,
    }), 'APPROVAL_EXPIRED');

    const crossApproval = timed.issueApply({
      proposalId: proposal.proposalId,
      acceptanceId: acceptance.id,
      identity: 'alice',
      ttlMs: 100,
    });
    assertApprovalCode(() => other.approvals.consume({
      approvalId: crossApproval.id,
      token: crossApproval.token,
      kind: 'apply',
      identity: 'alice',
      proposalId: proposal.proposalId,
    }), 'APPROVAL_NOT_FOUND');
  } finally {
    closeProject(project);
    closeProject(other.project);
  }
});

test('C1-05：重新审阅后旧 Apply Approval 失效', () => {
  const { project, edits, reviews, approvals, proposal, a } = reviewedProposal();
  try {
    const first = reviews.capture({
      proposalId: proposal.proposalId,
      reviewerIdentity: 'alice',
    });
    const approval = approvals.issueApply({
      proposalId: proposal.proposalId,
      acceptanceId: first.id,
      identity: 'alice',
    });
    edits.review(proposal.proposalId, {
      reviewer: 'service-test',
      decisions: [{ operationId: a, decision: 'reject' }],
    });
    reviews.capture({
      proposalId: proposal.proposalId,
      reviewerIdentity: 'alice',
    });
    assertApprovalCode(() => approvals.consume({
      approvalId: approval.id,
      token: approval.token,
      kind: 'apply',
      identity: 'alice',
      proposalId: proposal.proposalId,
    }), 'APPROVAL_STALE');
  } finally {
    closeProject(project);
  }
});

test('C1-06：proposalHash / acceptedOperationsHash / Save contentHash 绑定变化拒绝', () => {
  const { project, reviews, approvals, edits, proposal } = reviewedProposal();
  try {
    const acceptance = reviews.capture({
      proposalId: proposal.proposalId,
      reviewerIdentity: 'alice',
    });
    const approval = approvals.issueApply({
      proposalId: proposal.proposalId,
      acceptanceId: acceptance.id,
      identity: 'alice',
    });
    assertApprovalCode(() => approvals.consume({
      approvalId: approval.id,
      token: approval.token,
      kind: 'apply',
      identity: 'alice',
      proposalId: proposal.proposalId,
      proposalHash: 'different',
    }), 'APPROVAL_STALE');
    assertApprovalCode(() => approvals.consume({
      approvalId: approval.id,
      token: approval.token,
      kind: 'apply',
      identity: 'alice',
      proposalId: proposal.proposalId,
      acceptedOperationsHash: 'different',
    }), 'APPROVAL_STALE');

    const applied = edits.applyUnapproved(proposal.proposalId);
    edits.verify(applied.transaction.transactionId);
    const saveApproval = approvals.issueSave({
      transactionId: applied.transaction.transactionId,
      identity: 'alice',
    });
    assertApprovalCode(() => approvals.consume({
      approvalId: saveApproval.id,
      token: saveApproval.token,
      kind: 'save',
      identity: 'alice',
      transactionId: applied.transaction.transactionId,
      contentHash: 'different',
    }), 'APPROVAL_STALE');
  } finally {
    closeProject(project);
  }
});

test('C1-07：并发消费同一 token 只有一次成功', async () => {
  const { project, reviews, approvals, proposal } = reviewedProposal();
  try {
    const acceptance = reviews.capture({
      proposalId: proposal.proposalId,
      reviewerIdentity: 'alice',
    });
    const approval = approvals.issueApply({
      proposalId: proposal.proposalId,
      acceptanceId: acceptance.id,
      identity: 'alice',
    });
    const consume = () => approvals.consume({
      approvalId: approval.id,
      token: approval.token,
      kind: 'apply',
      identity: 'alice',
      proposalId: proposal.proposalId,
    });
    const results = await Promise.allSettled([
      Promise.resolve().then(consume),
      Promise.resolve().then(consume),
    ]);
    assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
    assert.equal(results.filter((result) => result.status === 'rejected').length, 1);
  } finally {
    closeProject(project);
  }
});

test('C1-08：消费状态跨数据库重开仍有效', () => {
  const { root, project, reviews, approvals, proposal } = reviewedProposal();
  const acceptance = reviews.capture({
    proposalId: proposal.proposalId,
    reviewerIdentity: 'alice',
  });
  const approval = approvals.issueApply({
    proposalId: proposal.proposalId,
    acceptanceId: acceptance.id,
    identity: 'alice',
  });
  approvals.consume({
    approvalId: approval.id,
    token: approval.token,
    kind: 'apply',
    identity: 'alice',
    proposalId: proposal.proposalId,
  });
  closeProject(project);
  const reopened = openProject(root);
  try {
    const reopenedApprovals = createExecutionApprovalService({
      db: reopened.db,
      projectId: reopened.projectId,
      reviewAcceptanceService: {},
    });
    assertApprovalCode(() => reopenedApprovals.consume({
      approvalId: approval.id,
      token: approval.token,
      kind: 'apply',
      identity: 'alice',
      proposalId: proposal.proposalId,
    }), 'APPROVAL_USED');
  } finally {
    closeProject(reopened);
  }
});

test('C1-09：HTTP body 不能伪造 reviewer / identity / deviceId', async () => {
  const { root, project, proposal } = reviewedProposal();
  let started;
  try {
    started = await startServer({
      port: 0,
      root,
      watch: false,
      hostIdentity: createHostIdentity({ identity: 'alice', deviceId: 'device-a' }),
    });
    const base = `http://127.0.0.1:${started.port}`;
    const response = await fetch(`${base}/api/documents/proposals/review`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        root,
        proposalId: proposal.proposalId,
        decisions: [{ operationId: proposal.operations[0].id, decision: 'accept' }],
        reviewer: 'attacker',
        identity: 'attacker',
        deviceId: 'evil-device',
      }),
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.reviewAcceptance.reviewerIdentity, 'alice');
    assert.equal(body.reviewAcceptance.deviceId, 'device-a');
    const reviewed = project.db.prepare(
      'SELECT reviewed_by FROM edit_operations WHERE proposal_id = ? ORDER BY op_index LIMIT 1',
    ).get(proposal.proposalId);
    assert.equal(reviewed.reviewed_by, 'alice');
  } finally {
    if (started) await started.shutdown();
    closeProject(project);
  }
});


test('C1-EXEC：命令 Approval 绑定工具名和参数 Hash，并且只能消费一次', () => {
  const fixture = setup();
  const commandHash = 'sha256:project-command-args';
  const approval = fixture.approvals.issueCommand({
    toolName: 'project.command',
    commandHash,
    identity: 'local-user',
  });
  assert.equal(approval.kind, 'exec');
  assert.equal(approval.toolName, 'project.command');
  fixture.approvals.assertUsable({
    approvalId: approval.id, token: approval.token, kind: 'exec', identity: 'local-user',
  });
  fixture.approvals.assertBinding({
    approvalId: approval.id, kind: 'exec', toolName: 'project.command', contentHash: commandHash,
  });
  assert.throws(() => fixture.approvals.assertBinding({
    approvalId: approval.id, kind: 'exec', toolName: 'project.command', contentHash: 'sha256:wrong',
  }), (error) => error.code === 'APPROVAL_BINDING');
  fixture.approvals.consume({
    approvalId: approval.id, token: approval.token, kind: 'exec',
    toolName: 'project.command', contentHash: commandHash,
    identity: 'local-user', callId: 'model-call-1',
  });
  assert.throws(() => fixture.approvals.assertUsable({
    approvalId: approval.id, token: approval.token, kind: 'exec', identity: 'local-user',
  }), (error) => error.code === 'APPROVAL_USED');
});
