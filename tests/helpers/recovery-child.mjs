#!/usr/bin/env node
/**
 * C3.0 cross-process recovery child.
 *
 * Modes (STARTNIGHT_C30_MODE):
 *   run            - run recovery normally
 *   hold           - claim the project lease, then sleep HOLD_MS before scanning
 *   hold-db-lock   - hold a SQLite write transaction for HOLD_MS (busy test)
 *
 * Optional:
 *   STARTNIGHT_C30_ROOT, STARTNIGHT_C30_OWNER, STARTNIGHT_C30_TTL_MS,
 *   STARTNIGHT_C30_HOLD_MS, STARTNIGHT_C30_CLAIM_MARKER,
 *   STARTNIGHT_C30_START_FILE
 */
import { existsSync, writeFileSync } from 'node:fs';

import { AuditLog } from '../../src/core/audit-log.js';
import { openProject } from '../../src/core/db.js';
import { DocumentService } from '../../src/core/document-service.js';
import { EditService } from '../../src/core/edit-service.js';
import { createApprovalIssuer } from '../../src/core/approval-issuer.js';
import { createRecoveryService } from '../../src/core/recovery-service.js';
import { createReviewAcceptanceService } from '../../src/core/review-acceptance-service.js';
import { createToolGateway } from '../../src/core/tool-gateway.js';

const sleepSync = (ms) => {
  const buffer = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(buffer, 0, 0, ms);
};

const root = process.env.STARTNIGHT_C30_ROOT;
const owner = process.env.STARTNIGHT_C30_OWNER || `child-${process.pid}`;
const ttlMs = Number(process.env.STARTNIGHT_C30_TTL_MS || 30000);
const holdMs = Number(process.env.STARTNIGHT_C30_HOLD_MS || 0);
const mode = process.env.STARTNIGHT_C30_MODE || 'run';
const marker = process.env.STARTNIGHT_C30_CLAIM_MARKER || null;
const startFile = process.env.STARTNIGHT_C30_START_FILE || null;

function waitForStart() {
  if (!startFile) return;
  const deadline = Date.now() + 20000;
  while (!existsSync(startFile)) {
    if (Date.now() > deadline) throw new Error('start barrier timeout');
    sleepSync(20);
  }
}

function output(value) {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

try {
  waitForStart();
  const project = openProject(root);

  if (mode === 'audit') {
    const audit = new AuditLog({ db: project.db, projectId: project.projectId });
    for (let i = 0; i < Number(process.env.STARTNIGHT_C30_AUDIT_COUNT || 25); i += 1) {
      audit.append('audit.stress', { owner, i });
    }
    output({ ok: true, mode, count: Number(process.env.STARTNIGHT_C30_AUDIT_COUNT || 25) });
    process.exit(0);
  }

  if (mode === 'hold-db-lock') {
    project.db.exec('BEGIN IMMEDIATE');
    if (marker) writeFileSync(marker, String(process.pid));
    sleepSync(holdMs);
    project.db.exec('ROLLBACK');
    output({ ok: true, mode });
    process.exit(0);
  }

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
  const approvals = createApprovalIssuer({
    db: project.db,
    projectId: project.projectId,
    reviewAcceptanceService: reviews,
  });
  const gateway = createToolGateway({
    db: project.db,
    projectId: project.projectId,
    root,
    allowedTools: [],
  });
  edits.approvalService = approvals.service;
  edits.toolGateway = gateway;
  const recovery = createRecoveryService({
    db: project.db,
    projectId: project.projectId,
    root,
    editService: edits,
    toolGateway: gateway,
    ownerId: owner,
  });

  const result = recovery.recover({
    ttlMs,
    afterClaim: () => {
      if (marker) writeFileSync(marker, String(process.pid));
      if (mode === 'hold' && holdMs > 0) sleepSync(holdMs);
    },
  });
  output({ ok: true, owner, ...result });
  process.exit(0);
} catch (error) {
  output({
    ok: false,
    owner,
    error: { code: error.code || error.name, message: error.message },
  });
  process.exit(2);
}
