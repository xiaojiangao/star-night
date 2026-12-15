import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { createAgentRunWaitService } from '../src/core/agent-run-wait-service.js';
import {
  AgentRunAcceptanceError,
  createAgentRunAcceptanceService,
} from '../src/core/agent-run-acceptance-service.js';
import { verifyWork } from '../src/core/work-verification.js';

function makeProject() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-acceptance-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'a.md'), '# A\n');
  const project = openProject(root);
  const waitService = createAgentRunWaitService({
    db: project.db,
    projectId: project.projectId,
  });
  const service = createAgentRunAcceptanceService({
    db: project.db,
    projectId: project.projectId,
    waitService,
  });
  return {
    root,
    project,
    db: project.db,
    service,
    waitService,
    seedRun(agentRunId, status = 'done') {
      project.db.prepare(`
        INSERT INTO agent_runs (id, project_id, root_agent, status, created_at)
        VALUES (?, ?, 'query', ?, ?)
      `).run(agentRunId, project.projectId, status, Date.now());
    },
    seedFailedEdit(agentRunId) {
      const toolCallId = `apply-failed-${randomUUID()}`;
      project.db.prepare(`
        INSERT INTO tool_calls (id, project_id, run_id, tool, status, policy, created_at)
        VALUES (?, ?, ?, 'document.apply_edit', 'failed', 'allow', ?)
      `).run(toolCallId, project.projectId, agentRunId, Date.now());
      project.db.prepare(`
        INSERT INTO edit_transactions
          (id, proposal_id, document_id, session_id, base_version_id,
           base_content_hash, accepted_operations, working_content_hash,
           working_snapshot_path, status, created_at, apply_tool_call_id)
        VALUES (?, ?, 'document-failed', 'session-failed', 'base-1',
                'base-hash', '[]', 'working-hash', '.startnight/working.json',
                'failed', ?, ?)
      `).run(randomUUID(), `proposal-failed-${randomUUID()}`, Date.now(), toolCallId);
    },
    seedSavedEdit(agentRunId) {
      for (const [id, tool] of [
        ['apply-call', 'document.apply_edit'],
        ['save-call', 'document.save'],
      ]) {
        project.db.prepare(`
          INSERT INTO tool_calls (id, project_id, run_id, tool, status, policy, created_at)
          VALUES (?, ?, ?, ?, 'succeeded', 'allow', ?)
        `).run(id, project.projectId, agentRunId, tool, Date.now());
      }
      const transactionId = randomUUID();
      project.db.prepare(`
        INSERT INTO edit_transactions
          (id, proposal_id, document_id, session_id, base_version_id,
           base_content_hash, accepted_operations, working_content_hash,
           working_snapshot_path, status, created_at, apply_tool_call_id,
           save_tool_call_id)
        VALUES (?, 'proposal-1', 'document-1', 'session-1', 'base-1',
                'base-hash', '[]', 'working-hash', '.startnight/working.json',
                'applied', ?, 'apply-call', 'save-call')
      `).run(transactionId, Date.now());
      project.db.prepare("UPDATE edit_transactions SET status = 'verified' WHERE id = ?").run(transactionId);
      project.db.prepare("UPDATE edit_transactions SET status = 'saving' WHERE id = ?").run(transactionId);
      project.db.prepare("UPDATE edit_transactions SET status = 'saved' WHERE id = ?").run(transactionId);
      project.db.prepare(`
        INSERT INTO edit_verifications
          (id, transaction_id, status, evidence, verified_by, created_at)
        VALUES (?, ?, 'verified', NULL, 'test', ?)
      `).run(randomUUID(), transactionId, Date.now());
      project.db.prepare(`
        INSERT INTO document_save_receipts
          (id, session_id, document_id, version_id, content_hash, bytes,
           status, created_at, transaction_id)
        VALUES (?, 'session-1', 'document-1', 'version-1', 'working-hash', 10,
                'saved', ?, ?)
      `).run(randomUUID(), Date.now(), transactionId);
    },
    close() {
      closeProject(project);
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test('acceptance is append-only and scoped to the run identity', () => {
  const fixture = makeProject();
  try {
    fixture.seedRun('run-1');
    const saved = fixture.service.record({
      agentRunId: 'run-1',
      decision: 'accepted',
      note: 'looks good',
      identity: 'local-user',
      deviceId: 'dev-1',
    });
    assert.equal(saved.decision, 'accepted');
    assert.equal(fixture.service.latest('run-1').id, saved.id);
    assert.throws(
      () => fixture.db.prepare(
        "UPDATE agent_run_acceptances SET decision = 'rejected' WHERE id = ?",
      ).run(saved.id),
      /append-only/,
    );
  } finally {
    fixture.close();
  }
});

test('acceptance is rejected while the run is still running or waiting', () => {
  const fixture = makeProject();
  try {
    fixture.seedRun('run-running', 'running');
    assert.throws(
      () => fixture.service.record({
        agentRunId: 'run-running',
        decision: 'accepted',
        identity: 'local-user',
      }),
      (error) => error instanceof AgentRunAcceptanceError
        && error.code === 'AGENT_RUN_NOT_TERMINAL',
    );
  } finally {
    fixture.close();
  }
});

test('acceptance idempotency key replays only identical requests', () => {
  const fixture = makeProject();
  try {
    fixture.seedRun('run-1');
    const first = fixture.service.record({
      agentRunId: 'run-1',
      decision: 'accepted',
      identity: 'local-user',
      idempotencyKey: 'accept-key-1',
    });
    const second = fixture.service.record({
      agentRunId: 'run-1',
      decision: 'accepted',
      identity: 'local-user',
      idempotencyKey: 'accept-key-1',
    });
    assert.equal(second.id, first.id);
    assert.equal(second.decision, 'accepted');
    assert.equal(fixture.service.list('run-1').length, 1);
  } finally {
    fixture.close();
  }
});

test('acceptance idempotency key rejects changed request parameters', () => {
  const fixture = makeProject();
  try {
    fixture.seedRun('run-1');
    fixture.seedRun('run-2');
    const first = fixture.service.record({
      agentRunId: 'run-1',
      decision: 'accepted',
      identity: 'local-user',
      deviceId: 'device-1',
      idempotencyKey: 'bound-key-1',
    });
    const conflicts = [
      { agentRunId: 'run-2', decision: 'accepted', identity: 'local-user', deviceId: 'device-1' },
      { agentRunId: 'run-1', decision: 'rejected', identity: 'local-user', deviceId: 'device-1' },
      { agentRunId: 'run-1', decision: 'accepted', identity: 'other-user', deviceId: 'device-1' },
      { agentRunId: 'run-1', decision: 'accepted', identity: 'local-user', deviceId: 'device-2' },
    ];
    for (const request of conflicts) {
      assert.throws(
        () => fixture.service.record({
          ...request,
          idempotencyKey: 'bound-key-1',
        }),
        (error) => error instanceof AgentRunAcceptanceError
          && error.code === 'ACCEPTANCE_IDEMPOTENCY_CONFLICT',
      );
    }
    assert.equal(fixture.service.list('run-1').length, 1);
    assert.equal(fixture.service.latest('run-1').id, first.id);
    assert.equal(fixture.service.latest('run-2'), null);
  } finally {
    fixture.close();
  }
});

test('acceptance idempotency key rejects changed note or evidenceRefs', () => {
  const fixture = makeProject();
  try {
    fixture.seedRun('run-1');
    const first = fixture.service.record({
      agentRunId: 'run-1',
      decision: 'accepted',
      identity: 'local-user',
      note: 'first note',
      evidenceRefs: ['file:a'],
      idempotencyKey: 'content-key-1',
    });
    const conflicts = [
      { note: 'second note', evidenceRefs: ['file:a'] },
      { note: 'first note', evidenceRefs: ['file:b'] },
      { note: 'first note', evidenceRefs: ['file:a', 'file:b'] },
    ];
    for (const change of conflicts) {
      assert.throws(
        () => fixture.service.record({
          agentRunId: 'run-1',
          decision: 'accepted',
          identity: 'local-user',
          note: change.note,
          evidenceRefs: change.evidenceRefs,
          idempotencyKey: 'content-key-1',
        }),
        (error) => error instanceof AgentRunAcceptanceError
          && error.code === 'ACCEPTANCE_IDEMPOTENCY_CONFLICT',
      );
    }
    const saved = fixture.service.latest('run-1');
    assert.equal(saved.id, first.id);
    assert.equal(saved.note, 'first note');
    assert.deepEqual(saved.evidenceRefs, ['file:a']);
    assert.equal(fixture.service.list('run-1').length, 1);
  } finally {
    fixture.close();
  }
});

test('acceptance idempotency normalizes note and evidenceRefs representations', () => {
  const fixture = makeProject();
  try {
    fixture.seedRun('run-1');
    const first = fixture.service.record({
      agentRunId: 'run-1',
      decision: 'accepted',
      identity: 'local-user',
      note: null,
      evidenceRefs: ['b', 'a', 'a'],
      idempotencyKey: 'normalize-key-1',
    });
    const replayEmpty = fixture.service.record({
      agentRunId: 'run-1',
      decision: 'accepted',
      identity: 'local-user',
      note: '',
      evidenceRefs: ['a', 'b'],
      idempotencyKey: 'normalize-key-1',
    });
    const replayWhitespace = fixture.service.record({
      agentRunId: 'run-1',
      decision: 'accepted',
      identity: 'local-user',
      note: '   ',
      evidenceRefs: ['a', 'b', 'b'],
      idempotencyKey: 'normalize-key-1',
    });
    assert.equal(replayEmpty.id, first.id);
    assert.equal(replayWhitespace.id, first.id);
    assert.equal(replayEmpty.outcome, first.outcome);
    assert.equal(replayWhitespace.verification.technical.status, first.technical.status);
    assert.equal(fixture.service.list('run-1').length, 1);
  } finally {
    fixture.close();
  }
});

test('acceptance rejects an unknown run and a missing identity', () => {
  const fixture = makeProject();
  try {
    assert.throws(
      () => fixture.service.record({
        agentRunId: 'missing-run',
        decision: 'accepted',
        identity: 'local-user',
      }),
      (error) => error instanceof AgentRunAcceptanceError
        && error.code === 'AGENT_RUN_NOT_FOUND',
    );
    fixture.seedRun('run-1');
    assert.throws(
      () => fixture.service.record({
        agentRunId: 'run-1',
        decision: 'accepted',
        identity: '',
      }),
      (error) => error instanceof AgentRunAcceptanceError
        && error.code === 'ACCEPTANCE_IDENTITY_REQUIRED',
    );
  } finally {
    fixture.close();
  }
});

test('acceptance recomputes and persists the task outcome after settle', () => {
  const fixture = makeProject();
  try {
    fixture.seedRun('run-1', 'done');
    fixture.seedSavedEdit('run-1');
    const before = verifyWork({
      db: fixture.db,
      projectId: fixture.project.projectId,
      agentRunId: 'run-1',
      loopStatus: 'succeeded',
    });
    assert.equal(before.status, 'verified');
    assert.equal(before.outcome, 'partial_success');

    const accepted = fixture.service.record({
      agentRunId: 'run-1',
      decision: 'accepted',
      identity: 'local-user',
    });
    assert.equal(accepted.outcome, 'success');
    assert.equal(accepted.verification.status, 'verified');

    const row = fixture.db.prepare(
      'SELECT outcome, verification FROM agent_runs WHERE id = ?',
    ).get('run-1');
    assert.equal(row.outcome, 'success');
    assert.equal(JSON.parse(row.verification).status, 'verified');
  } finally {
    fixture.close();
  }
});

test('rejected acceptance preserves technical verification evidence', () => {
  const fixture = makeProject();
  try {
    fixture.seedRun('run-1', 'done');
    fixture.seedSavedEdit('run-1');
    const rejected = fixture.service.record({
      agentRunId: 'run-1',
      decision: 'rejected',
      identity: 'local-user',
    });
    assert.equal(rejected.outcome, 'partial_success');
    assert.equal(rejected.technical.status, 'verified');
    const row = fixture.db.prepare(
      'SELECT outcome, technical_verification, verification FROM agent_runs WHERE id = ?',
    ).get('run-1');
    assert.equal(row.outcome, 'partial_success');
    assert.equal(JSON.parse(row.technical_verification).status, 'verified');
    assert.equal(JSON.parse(row.verification).technical.status, 'verified');
    assert.equal(JSON.parse(row.verification).acceptance.decision, 'rejected');
  } finally {
    fixture.close();
  }
});

test('acceptance cannot override failed technical verification', () => {
  const fixture = makeProject();
  try {
    fixture.seedRun('run-1', 'done');
    fixture.seedFailedEdit('run-1');
    const accepted = fixture.service.record({
      agentRunId: 'run-1',
      decision: 'accepted',
      identity: 'local-user',
    });
    assert.equal(accepted.outcome, 'failed');
    assert.equal(accepted.technical.status, 'failed');
    const row = fixture.db.prepare(
      'SELECT outcome, technical_verification FROM agent_runs WHERE id = ?',
    ).get('run-1');
    assert.equal(row.outcome, 'failed');
    assert.equal(JSON.parse(row.technical_verification).status, 'failed');
  } finally {
    fixture.close();
  }
});

test('acceptance cannot turn unverified work into success', () => {
  const fixture = makeProject();
  try {
    fixture.seedRun('run-1', 'done');
    const accepted = fixture.service.record({
      agentRunId: 'run-1',
      decision: 'accepted',
      identity: 'local-user',
    });
    assert.equal(accepted.outcome, 'unverified');
    assert.equal(accepted.technical.status, 'unverified');
  } finally {
    fixture.close();
  }
});

test('recording a later acceptance never overwrites technical_verification', () => {
  const fixture = makeProject();
  try {
    fixture.seedRun('run-1', 'done');
    fixture.seedSavedEdit('run-1');
    const accepted = fixture.service.record({
      agentRunId: 'run-1',
      decision: 'accepted',
      identity: 'local-user',
    });
    assert.equal(accepted.outcome, 'success');
    const before = fixture.db.prepare(
      'SELECT technical_verification FROM agent_runs WHERE id = ?',
    ).get('run-1').technical_verification;
    const rejected = fixture.service.record({
      agentRunId: 'run-1',
      decision: 'rejected',
      identity: 'local-user',
    });
    assert.equal(rejected.outcome, 'partial_success');
    const after = fixture.db.prepare(
      'SELECT technical_verification FROM agent_runs WHERE id = ?',
    ).get('run-1').technical_verification;
    assert.equal(after, before);
    assert.equal(JSON.parse(after).status, 'verified');
  } finally {
    fixture.close();
  }
});

test('MessageBus failure does not change a persisted acceptance result', () => {
  const fixture = makeProject();
  try {
    fixture.seedRun('run-1', 'done');
    fixture.seedSavedEdit('run-1');
    fixture.service.messageBus = {
      publish() {
        throw new Error('bus down');
      },
    };
    const accepted = fixture.service.record({
      agentRunId: 'run-1',
      decision: 'accepted',
      identity: 'local-user',
    });
    assert.equal(accepted.outcome, 'success');
    assert.equal(accepted.technical.status, 'verified');
    assert.equal(accepted.verification.technical.status, 'verified');
    assert.equal(accepted.eventPublished, false);
    const row = fixture.db.prepare(
      'SELECT outcome, technical_verification FROM agent_runs WHERE id = ?',
    ).get('run-1');
    assert.equal(row.outcome, 'success');
    assert.equal(JSON.parse(row.technical_verification).status, 'verified');
  } finally {
    fixture.close();
  }
});

test('database persistence failure is exposed and never returned as success', () => {
  const fixture = makeProject();
  try {
    fixture.seedRun('run-1', 'done');
    fixture.seedSavedEdit('run-1');
    const service = createAgentRunAcceptanceService({
      db: fixture.db,
      projectId: fixture.project.projectId,
      waitService: {
        setTechnicalVerification() {},
        updateOutcome() {
          throw new Error('database write failed');
        },
      },
    });
    assert.throws(
      () => service.record({
        agentRunId: 'run-1',
        decision: 'accepted',
        identity: 'local-user',
      }),
      (error) => error instanceof AgentRunAcceptanceError
        && error.code === 'ACCEPTANCE_PERSISTENCE_FAILED'
        && error.acceptance?.decision === 'accepted'
        && error.technical?.status === 'verified'
        && error.outcome === 'success',
    );
    const audit = fixture.db.prepare(`
      SELECT action FROM audit_log
      WHERE project_id = ? AND action = 'work.acceptance.persistence_failed'
      ORDER BY seq DESC LIMIT 1
    `).get(fixture.project.projectId);
    assert.ok(audit, '持久化失败必须写入审计记录');
  } finally {
    fixture.close();
  }
});

test('event publish success and failure persist the same technical verification', () => {
  const fixture = makeProject();
  try {
    fixture.seedRun('run-1', 'done');
    fixture.seedSavedEdit('run-1');
    const first = fixture.service.record({
      agentRunId: 'run-1',
      decision: 'accepted',
      identity: 'local-user',
    });
    assert.equal(first.eventPublished, true);
    const before = fixture.db.prepare(
      'SELECT technical_verification FROM agent_runs WHERE id = ?',
    ).get('run-1').technical_verification;

    fixture.service.messageBus = {
      publish() {
        throw new Error('bus down');
      },
    };
    const second = fixture.service.record({
      agentRunId: 'run-1',
      decision: 'rejected',
      identity: 'local-user',
    });
    assert.equal(second.eventPublished, false);
    assert.equal(second.technical.status, 'verified');
    assert.equal(second.verification.technical.status, 'verified');
    assert.equal(second.outcome, 'partial_success');
    const after = fixture.db.prepare(
      'SELECT technical_verification FROM agent_runs WHERE id = ?',
    ).get('run-1').technical_verification;
    assert.equal(after, before);
  } finally {
    fixture.close();
  }
});

test('idempotent retry recovers a failed settlement without duplicating acceptance', () => {
  const fixture = makeProject();
  try {
    fixture.seedRun('run-1', 'done');
    fixture.seedSavedEdit('run-1');
    let failOnce = true;
    const waitService = {
      setTechnicalVerification: (args) => fixture.waitService.setTechnicalVerification(args),
      updateOutcome: (args) => {
        if (failOnce) {
          failOnce = false;
          throw new Error('database write failed');
        }
        return fixture.waitService.updateOutcome(args);
      },
    };
    const service = createAgentRunAcceptanceService({
      db: fixture.db,
      projectId: fixture.project.projectId,
      waitService,
    });
    assert.throws(
      () => service.record({
        agentRunId: 'run-1',
        decision: 'accepted',
        identity: 'local-user',
        idempotencyKey: 'retry-key-1',
      }),
      (error) => error instanceof AgentRunAcceptanceError
        && error.code === 'ACCEPTANCE_PERSISTENCE_FAILED',
    );
    assert.equal(
      fixture.db.prepare(
        'SELECT COUNT(*) AS n FROM agent_run_acceptances WHERE project_id = ?',
      ).get(fixture.project.projectId).n,
      1,
    );

    const retry = service.record({
      agentRunId: 'run-1',
      decision: 'accepted',
      identity: 'local-user',
      idempotencyKey: 'retry-key-1',
    });
    assert.equal(retry.outcome, 'success');
    assert.equal(retry.technical.status, 'verified');
    assert.equal(retry.verification.technical.status, 'verified');
    assert.equal(retry.eventPublished, true);
    assert.equal(
      fixture.db.prepare(
        'SELECT COUNT(*) AS n FROM agent_run_acceptances WHERE project_id = ?',
      ).get(fixture.project.projectId).n,
      1,
    );
    const row = fixture.db.prepare(
      'SELECT outcome, technical_verification FROM agent_runs WHERE id = ?',
    ).get('run-1');
    assert.equal(row.outcome, 'success');
    assert.equal(JSON.parse(row.technical_verification).status, 'verified');
  } finally {
    fixture.close();
  }
});

test('already settled idempotent retry returns the complete result', () => {
  const fixture = makeProject();
  try {
    fixture.seedRun('run-1', 'done');
    fixture.seedSavedEdit('run-1');
    const first = fixture.service.record({
      agentRunId: 'run-1',
      decision: 'accepted',
      identity: 'local-user',
      idempotencyKey: 'complete-key-1',
    });
    const second = fixture.service.record({
      agentRunId: 'run-1',
      decision: 'accepted',
      identity: 'local-user',
      idempotencyKey: 'complete-key-1',
    });
    assert.equal(second.id, first.id);
    assert.equal(second.outcome, 'success');
    assert.equal(second.technical.status, 'verified');
    assert.equal(second.verification.technical.status, 'verified');
    assert.equal(second.verification.acceptance.id, first.id);
    assert.equal(
      fixture.db.prepare(
        'SELECT COUNT(*) AS n FROM agent_run_acceptances WHERE project_id = ?',
      ).get(fixture.project.projectId).n,
      1,
    );
  } finally {
    fixture.close();
  }
});

test('MessageBus failure is retried on idempotent retry without duplicate events', () => {
  const fixture = makeProject();
  try {
    fixture.seedRun('run-1', 'done');
    fixture.seedSavedEdit('run-1');
    let failOnce = true;
    let received = 0;
    fixture.service.messageBus.subscribe((event) => {
      if (event.type !== 'work.accepted') return;
      if (failOnce) {
        failOnce = false;
        throw new Error('subscriber down');
      }
      received += 1;
    });

    const first = fixture.service.record({
      agentRunId: 'run-1',
      decision: 'accepted',
      identity: 'local-user',
      idempotencyKey: 'event-key-1',
    });
    assert.equal(first.outcome, 'success');
    assert.equal(first.technical.status, 'verified');
    assert.equal(first.eventPublished, false);
    assert.equal(received, 0);
    const countEvents = () => fixture.db.prepare(`
      SELECT COUNT(*) AS n FROM bus_events
      WHERE project_id = ? AND type = 'work.accepted'
    `).get(fixture.project.projectId).n;
    assert.equal(countEvents(), 0);

    const retry = fixture.service.record({
      agentRunId: 'run-1',
      decision: 'accepted',
      identity: 'local-user',
      idempotencyKey: 'event-key-1',
    });
    assert.equal(retry.outcome, 'success');
    assert.equal(retry.eventPublished, true);
    assert.equal(received, 1);
    assert.equal(countEvents(), 1);

    const retryAgain = fixture.service.record({
      agentRunId: 'run-1',
      decision: 'accepted',
      identity: 'local-user',
      idempotencyKey: 'event-key-1',
    });
    assert.equal(retryAgain.eventPublished, true);
    assert.equal(received, 1);
    assert.equal(countEvents(), 1);
  } finally {
    fixture.close();
  }
});

test('acceptance from another project is not visible', () => {
  const fixture = makeProject();
  try {
    fixture.seedRun('run-1');
    fixture.service.record({
      agentRunId: 'run-1',
      decision: 'accepted',
      identity: 'local-user',
    });
    const other = createAgentRunAcceptanceService({
      db: fixture.db,
      projectId: 'other-project',
    });
    assert.equal(other.latest('run-1'), null);
    assert.deepEqual(other.list('run-1'), []);
  } finally {
    fixture.close();
  }
});
