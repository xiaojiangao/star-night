import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { createResultVerifier } from '../src/core/result-verifier.js';

function makeProject() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-result-verifier-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'a.md'), '# A\n');
  const project = openProject(root);
  const verifier = createResultVerifier({
    db: project.db,
    projectId: project.projectId,
    root,
  });
  return {
    root,
    project,
    verifier,
    addVerification(transactionId, status) {
      project.db.prepare(`
        INSERT INTO edit_verifications
          (id, transaction_id, status, evidence, verified_by, created_at)
        VALUES (?, ?, ?, NULL, 'test', ?)
      `).run(randomUUID(), transactionId, status, Date.now());
    },
    close() {
      closeProject(project);
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function verifyEdit(verifier, transactionId, content) {
  return verifier.verify({
    tool: 'document.verify_edit',
    args: { transactionId },
    content,
  });
}

test('verify_edit rejects a handler claim with no durable verification record', () => {
  const fixture = makeProject();
  try {
    const result = verifyEdit(fixture.verifier, 'tx-missing', { status: 'verified', ok: true });
    assert.equal(result.status, 'verification_incomplete');
  } finally {
    fixture.close();
  }
});

test('verify_edit trusts the durable failed record over a handler success claim', () => {
  const fixture = makeProject();
  try {
    fixture.addVerification('tx-failed', 'failed');
    const result = verifyEdit(fixture.verifier, 'tx-failed', { status: 'verified', ok: true });
    assert.equal(result.status, 'verification_failed');
  } finally {
    fixture.close();
  }
});

test('verify_edit returns verified only when the durable record agrees', () => {
  const fixture = makeProject();
  try {
    fixture.addVerification('tx-ok', 'verified');
    const result = verifyEdit(fixture.verifier, 'tx-ok', { status: 'verified', ok: true });
    assert.equal(result.status, 'verified');
  } finally {
    fixture.close();
  }
});

test('verify_edit treats contradictory content and record as incomplete', () => {
  const fixture = makeProject();
  try {
    fixture.addVerification('tx-contradiction', 'verified');
    const result = verifyEdit(fixture.verifier, 'tx-contradiction', {
      status: 'verification_incomplete',
      ok: false,
    });
    assert.equal(result.status, 'verification_incomplete');
  } finally {
    fixture.close();
  }
});
