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
import test from 'node:test';

import { closeProject, openProject } from '../src/core/db.js';
import { DocumentService } from '../src/core/document-service.js';
import { EditService, operationsFromModelResponse } from '../src/core/edit-service.js';
import { startServer } from '../src/server.js';

const roots = [];

function setup(content = 'alpha\nbeta\ngamma\n', file = 'doc.txt') {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-edit-'));
  roots.push(root);
  writeFileSync(path.join(root, file), content);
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
  return { root, project, documents, edits, file };
}

function cleanup(root) {
  try { rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); } catch { /* ignore */ }
}

test.after(() => {
  for (const root of roots) cleanup(root);
});

test('model edit responses are converted to exact offsets only within the selection', () => {
  const base = 'alpha\nbeta\ngamma\n';
  const parsed = operationsFromModelResponse(
    '```json\n{"rationale":"uppercase beta","edits":[{"find":"beta","replace":"BETA","reason":"test"}]}\n```',
    base,
    { selection: { start: 6, end: 10 } },
  );
  assert.equal(parsed.rationale, 'uppercase beta');
  assert.equal(parsed.operations[0].start, 6);
  assert.equal(parsed.operations[0].before, 'beta');
  assert.equal(parsed.operations[0].after, 'BETA');
  assert.throws(
    () => operationsFromModelResponse(
      '{"edits":[{"find":"alpha","replace":"A"}]}',
      base,
      { selection: { start: 6, end: 10 } },
    ),
    (error) => error.code === 'MODEL_UPDATE_NOT_FOUND',
  );
  assert.throws(
    () => operationsFromModelResponse(
      '{"edits":[{"find":"a","replace":"A"}]}',
      'aa\n',
    ),
    (error) => error.code === 'MODEL_UPDATE_AMBIGUOUS',
  );
});

test('proposal is immutable and partial review applies only accepted operations', () => {
  const { root, project, documents, edits } = setup();
  try {
    const opened = documents.open({ relPath: 'doc.txt', mode: 'edit' });
    const proposal = edits.createProposal({
      sessionId: opened.session.sessionId,
      taskId: 'task-001',
      workPackageId: 'wp-1',
      rationale: 'fix alpha and gamma; keep beta',
      operations: [
        { op: 'replace_text', start: 0, end: 5, before: 'alpha', after: 'ALPHA' },
        { op: 'replace_text', start: 6, end: 10, before: 'beta', after: 'BETA' },
        { op: 'replace_text', start: 11, end: 16, before: 'gamma', after: 'GAMMA' },
      ],
      evidenceRefs: [],
    });
    assert.equal(proposal.taskId, 'task-001');
    assert.equal(proposal.workPackageId, 'wp-1');
    assert.equal(proposal.operations.length, 3);
    assert.ok(proposal.operations.every((item) => item.id));
    assert.equal(proposal.operations[0].before, 'alpha');
    assert.equal(proposal.operations[0].after, 'ALPHA');
    assert.match(proposal.operations[0].unified, /alpha/);
    assert.equal(proposal.status, 'proposed');

    const a = proposal.operations[0].id;
    const b = proposal.operations[1].id;
    const c = proposal.operations[2].id;
    const reviewed = edits.review(proposal.proposalId, {
      reviewer: 'user',
      decisions: [
        { operationId: a, decision: 'accept' },
        { operationId: b, decision: 'reject' },
        { operationId: c, decision: 'accept' },
      ],
    });
    assert.equal(reviewed.operations.find((item) => item.id === b).reviewStatus, 'rejected');

    const applied = edits.applyUnapproved(proposal.proposalId);
    assert.equal(applied.transaction.status, 'applied');
    assert.match(applied.content, /ALPHA\nbeta\nGAMMA/);
    assert.doesNotMatch(applied.content, /BETA/);
    assert.equal(readFileSync(path.join(root, 'doc.txt'), 'utf8'), 'alpha\nbeta\ngamma\n');
    assert.deepEqual(applied.transaction.acceptedOperations, [a, c]);

    const verified = edits.verify(applied.transaction.transactionId);
    assert.equal(verified.status, 'verified');
    assert.equal(verified.ok, true);
    const saved = edits.saveUnapproved(applied.transaction.transactionId);
    assert.equal(saved.status, 'saved');
    assert.ok(saved.savedVersionId);
    assert.equal(readFileSync(path.join(root, 'doc.txt'), 'utf8'), 'ALPHA\nbeta\nGAMMA\n');
    assert.equal(documents.read(opened.session.sessionId).content, 'ALPHA\nbeta\nGAMMA\n');

    const repeated = edits.applyUnapproved(proposal.proposalId);
    assert.equal(repeated.idempotent, true);
    assert.equal(repeated.transaction.transactionId, applied.transaction.transactionId);
  } finally {
    closeProject(project);
  }
});

test('proposal tampering is detected by the persisted hash', () => {
  const { project, documents, edits } = setup();
  try {
    const opened = documents.open({ relPath: 'doc.txt', mode: 'edit' });
    const proposal = edits.createProposal({
      sessionId: opened.session.sessionId,
      rationale: 'change alpha',
      operations: [{ op: 'replace_text', start: 0, end: 5, before: 'alpha', after: 'ALPHA' }],
    });
    project.db.prepare('UPDATE edit_operations SET after_value = ? WHERE proposal_id = ?')
      .run('TAMPERED', proposal.proposalId);
    assert.throws(
      () => edits.getProposal(proposal.proposalId),
      (error) => error.code === 'PROPOSAL_TAMPERED',
    );
  } finally {
    closeProject(project);
  }
});

test('stale base version and external changes cannot be applied', () => {
  const { root, project, documents, edits } = setup();
  try {
    const opened = documents.open({ relPath: 'doc.txt', mode: 'edit' });
    const proposal = edits.createProposal({
      sessionId: opened.session.sessionId,
      rationale: 'change alpha',
      operations: [{ op: 'replace_text', start: 0, end: 5, before: 'alpha', after: 'ALPHA' }],
    });
    edits.review(proposal.proposalId, {
      decisions: [{ operationId: proposal.operations[0].id, decision: 'accept' }],
    });
    writeFileSync(path.join(root, 'doc.txt'), 'external\n');
    assert.throws(
      () => edits.applyUnapproved(proposal.proposalId),
      (error) => error.code === 'EXTERNAL_CHANGE',
    );
    assert.equal(readFileSync(path.join(root, 'doc.txt'), 'utf8'), 'external\n');
  } finally {
    closeProject(project);
  }
});

test('verification is independent and format failures block save', () => {
  const { root, project, documents, edits } = setup('{ "a": 1 }\n', 'data.json');
  try {
    const opened = documents.open({ relPath: 'data.json', mode: 'edit' });
    const invalid = edits.createProposal({
      sessionId: opened.session.sessionId,
      rationale: 'make JSON invalid',
      operations: [{ op: 'replace_text', start: 7, end: 8, before: '1', after: '[' }],
      verificationPlan: { checks: ['non_empty', 'json'] },
    });
    edits.review(invalid.proposalId, {
      decisions: [{ operationId: invalid.operations[0].id, decision: 'accept' }],
    });
    const applied = edits.applyUnapproved(invalid.proposalId);
    const verification = edits.verify(applied.transaction.transactionId);
    assert.equal(verification.ok, false);
    assert.ok(verification.verification.checks.some((check) => check.check === 'json' && !check.ok));
    assert.throws(
      () => edits.saveUnapproved(applied.transaction.transactionId),
      (error) => error.code === 'TRANSACTION_NOT_VERIFIED',
    );
    assert.equal(readFileSync(path.join(root, 'data.json'), 'utf8'), '{ "a": 1 }\n');
  } finally {
    closeProject(project);
  }
});

test('verification checks XML, CSV columns and JavaScript syntax independently', () => {
  const cases = [
    { file: 'bad.xml', content: '<root><item>1</item></root>', start: 13, end: 20, before: '</item>', after: '</bad>' },
    { file: 'bad.csv', content: 'a,b\n1,2\n', start: 6, end: 7, before: '2', after: '2,3' },
    { file: 'bad.js', content: 'const a = 1;\n', start: 10, end: 11, before: '1', after: '(' },
  ];
  for (const item of cases) {
    const { root, project, documents, edits } = setup(item.content, item.file);
    try {
      const opened = documents.open({ relPath: item.file, mode: 'edit' });
      const proposal = edits.createProposal({
        sessionId: opened.session.sessionId,
        rationale: 'introduce a verification failure',
        operations: [{ op: 'replace_text', start: item.start, end: item.end, before: item.before, after: item.after }],
      });
      edits.review(proposal.proposalId, {
        decisions: [{ operationId: proposal.operations[0].id, decision: 'accept' }],
      });
      const applied = edits.applyUnapproved(proposal.proposalId);
      const verified = edits.verify(applied.transaction.transactionId);
      assert.equal(verified.ok, false, item.file);
      assert.ok(
        verified.verification.checks.some((check) => !check.ok),
        item.file,
      );
      assert.throws(
        () => edits.saveUnapproved(applied.transaction.transactionId),
        (error) => error.code === 'TRANSACTION_NOT_VERIFIED',
      );
      assert.equal(readFileSync(path.join(root, item.file), 'utf8'), item.content);
    } finally {
      closeProject(project);
    }
  }
});

test('recovery does not claim success without a transaction-bound receipt', () => {
  const { root, project, documents, edits } = setup('one\n');
  try {
    const opened = documents.open({ relPath: 'doc.txt', mode: 'edit' });
    const proposal = edits.createProposal({
      sessionId: opened.session.sessionId,
      rationale: 'change one',
      operations: [{ op: 'replace_text', start: 0, end: 3, before: 'one', after: 'two' }],
    });
    edits.review(proposal.proposalId, {
      decisions: [{ operationId: proposal.operations[0].id, decision: 'accept' }],
    });
    const applied = edits.applyUnapproved(proposal.proposalId);
    edits.verify(applied.transaction.transactionId);
    const transaction = edits.db.prepare('SELECT * FROM edit_transactions WHERE id = ?')
      .get(applied.transaction.transactionId);
    const working = readFileSync(path.join(root, '.startnight', transaction.working_snapshot_path));
    // Simulate the crash window: the file/version exist, but the receipt was
    // written outside this transaction (transaction_id NULL).
    documents.save({
      sessionId: opened.session.sessionId,
      content: working,
      expectedVersionId: opened.session.baseVersionId,
      expectedHash: opened.version.contentHash,
    });
    edits.db.prepare("UPDATE edit_transactions SET status = 'saving' WHERE id = ?")
      .run(transaction.id);
    const recovered = edits.recover(transaction.id);
    // C2.3: a matching file hash is not enough; without a transaction-bound
    // receipt the honest outcome is recovery_required, not "saved".
    assert.equal(recovered.action, 'recovery_required');
    assert.equal(recovered.transaction.status, 'recovery_required');
  } finally {
    closeProject(project);
  }
});

test('expired evidence blocks verification and save', () => {
  const { root, project, documents, edits } = setup('target\n', 'target.txt');
  try {
    writeFileSync(path.join(root, 'evidence.txt'), 'evidence v1\n');
    const target = documents.open({ relPath: 'target.txt', mode: 'edit' });
    const evidence = documents.open({ relPath: 'evidence.txt' });
    const proposal = edits.createProposal({
      sessionId: target.session.sessionId,
      rationale: 'change target using evidence',
      operations: [{ op: 'replace_text', start: 0, end: 6, before: 'target', after: 'TARGET' }],
      evidenceRefs: [{
        type: 'document_version',
        documentId: evidence.document.documentId,
        versionId: evidence.version.id,
        contentHash: evidence.version.contentHash,
      }],
    });
    edits.review(proposal.proposalId, {
      decisions: [{ operationId: proposal.operations[0].id, decision: 'accept' }],
    });
    writeFileSync(path.join(root, 'evidence.txt'), 'evidence v2\n');
    documents.open({ relPath: 'evidence.txt' });
    const applied = edits.applyUnapproved(proposal.proposalId);
    const verified = edits.verify(applied.transaction.transactionId);
    assert.equal(verified.ok, false);
    assert.equal(verified.verification.evidence.ok, false);
    assert.throws(
      () => edits.saveUnapproved(applied.transaction.transactionId),
      (error) => error.code === 'TRANSACTION_NOT_VERIFIED',
    );
  } finally {
    closeProject(project);
  }
});

test('edit proposal API completes create/review/apply/verify/save', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-edit-api-'));
  roots.push(root);
  writeFileSync(path.join(root, 'api.txt'), 'alpha\n');
  const started = await startServer({
    port: 0,
    root,
    watch: false,
    processInstanceId: 'proc-edit-api',
    singleInstanceOwned: true,
  });
  const base = `http://127.0.0.1:${started.port}`;
  try {
    const openedRes = await fetch(`${base}/api/documents/open`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ root, file: 'api.txt', mode: 'edit' }),
    });
    const opened = await openedRes.json();
    const proposalRes = await fetch(`${base}/api/documents/proposals`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        root,
        sessionId: opened.session.sessionId,
        rationale: 'uppercase',
        operations: [{ op: 'replace_text', start: 0, end: 5, before: 'alpha', after: 'ALPHA' }],
      }),
    });
    assert.equal(proposalRes.status, 200);
    const proposal = (await proposalRes.json()).proposal;
    const reviewed = await fetch(`${base}/api/documents/proposals/review`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        root,
        proposalId: proposal.proposalId,
        decisions: [{ operationId: proposal.operations[0].id, decision: 'accept' }],
      }),
    });
    assert.equal(reviewed.status, 200);
    const applyApprovalRes = await fetch(`${base}/api/documents/proposals/apply-approval`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ root, proposalId: proposal.proposalId }),
    });
    assert.equal(applyApprovalRes.status, 200);
    const applyApproval = await applyApprovalRes.json();
    const appliedRes = await fetch(`${base}/api/documents/proposals/apply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        root,
        proposalId: proposal.proposalId,
        approvalId: applyApproval.approvalId,
        approvalToken: applyApproval.approvalToken,
      }),
    });
    assert.equal(appliedRes.status, 200);
    const applied = await appliedRes.json();
    const verifyRes = await fetch(`${base}/api/documents/edit-transactions/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ root, transactionId: applied.transaction.transactionId }),
    });
    assert.equal(verifyRes.status, 200);
    assert.equal((await verifyRes.json()).ok, true);
    const saveApprovalRes = await fetch(`${base}/api/documents/edit-transactions/save-approval`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ root, transactionId: applied.transaction.transactionId }),
    });
    assert.equal(saveApprovalRes.status, 200);
    const saveApproval = await saveApprovalRes.json();
    const saveRes = await fetch(`${base}/api/documents/edit-transactions/save`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        root,
        transactionId: applied.transaction.transactionId,
        approvalId: saveApproval.approvalId,
        approvalToken: saveApproval.approvalToken,
      }),
    });
    assert.equal(saveRes.status, 200);
    assert.equal(readFileSync(path.join(root, 'api.txt'), 'utf8'), 'ALPHA\n');
  } finally {
    await started.shutdown();
    cleanup(root);
  }
});


test('Save replay is keyed by persisted edit transaction, not a model-generated external key', () => {
  const edit = Object.create(EditService.prototype);
  const savedRow = { id: 'tx-saved', proposal_id: 'proposal-1', status: 'saved' };
  edit.approvalService = {};
  edit.toolGateway = {};
  edit.db = {
    prepare() {
      return { get() { return savedRow; } };
    },
  };
  edit._notifyProposalTerminal = () => {};
  edit._transactionView = (row) => row;

  const result = edit.saveWithApproval('tx-saved', {
    idempotencyKey: 'model-generated-key-does-not-match-transaction',
  });
  assert.equal(result.idempotent, true);
  assert.equal(result.transaction.id, 'tx-saved');
});
