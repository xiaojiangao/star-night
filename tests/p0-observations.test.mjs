import test from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { AgentRuntime } from '../src/core/agent-runtime.js';
import { createObservationRecorder } from '../src/core/agent-tool-observation.js';
import { MockToolProvider } from '../src/core/provider.js';
import { createReadOnlyToolRuntime } from '../src/core/tool-runtime.js';

function makeFixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-observations-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'a.md'), '# A\n');
  const project = openProject(root);
  const recorder = createObservationRecorder({
    db: project.db,
    projectId: project.projectId,
    root,
    maxInlineBytes: 128,
    previewChars: 48,
  });
  return {
    root,
    project,
    recorder,
    close() {
      closeProject(project);
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function resultFor(callId, content) {
  return {
    type: 'tool_result',
    callId,
    tool: 'file.read',
    status: 'succeeded',
    summary: 'file.read 执行完成。',
    data: { content, authority: 'data', trustedForInstructions: false },
    verification: { outputSchema: 'passed', business: 'not_applicable', checks: [] },
    execution: { startedAt: 1, durationMs: 2, state: 'confirmed_succeeded', outcome: 'confirmed_success' },
  };
}

test('observation redacts secrets and truncates large results', () => {
  const fixture = makeFixture();
  try {
    const saved = fixture.recorder.record({
      agentRunId: 'run-1',
      toolCallId: 'call-1',
      tool: 'file.read',
      status: 'succeeded',
      result: resultFor('call-1', `token=super-secret ${'x'.repeat(1000)}`),
    });
    assert.equal(saved.truncated, true);
    assert.match(saved.artifactRef, /agent-observations/);
    const row = fixture.recorder.get(saved.id);
    assert.doesNotMatch(row.content_json, /super-secret/);
    const full = readFileSync(path.join(fixture.root, saved.artifactRef), 'utf8');
    assert.doesNotMatch(full, /super-secret/);
    assert.match(full, /REDACTED/);
  } finally {
    fixture.close();
  }
});

test('observation summary and taint metadata redact secrets independently of content JSON', () => {
  const fixture = makeFixture();
  try {
    const saved = fixture.recorder.record({
      agentRunId: 'run-summary-secret',
      toolCallId: 'call-summary-secret',
      tool: 'file.read',
      status: 'failed',
      result: {
        ...resultFor('call-summary-secret', 'ordinary content'),
        summary: 'Request failed: Authorization: Bearer summary-secret-123',
        data: {
          content: 'ordinary content',
          taint: ['credential=taint-secret-456', 'untrusted'],
        },
      },
    });
    const row = fixture.recorder.get(saved.id);
    const persisted = JSON.stringify(row);
    assert.equal(persisted.includes('summary-secret-123'), false);
    assert.equal(persisted.includes('taint-secret-456'), false);
    assert.match(row.summary, /REDACTED/);
    assert.match(row.taint, /REDACTED/);
    assert.match(row.taint, /untrusted/);
  } finally {
    fixture.close();
  }
});

test('observation recursively redacts structured secret fields before writing rows and artifacts', () => {
  const fixture = makeFixture();
  try {
    const payload = resultFor('call-structured-secret', 'ordinary content');
    payload.data.metadata = {
      secretValue: 'nested-secret-value-123',
      nested: { apiKey: 'nested-api-key-456' },
      safeLabel: 'ordinary metadata',
    };
    payload.data.content = 'x'.repeat(1000);
    const saved = fixture.recorder.record({
      agentRunId: 'run-structured-secret',
      toolCallId: 'call-structured-secret',
      tool: 'file.read',
      status: 'succeeded',
      result: payload,
    });
    assert.equal(saved.truncated, true);
    const row = fixture.recorder.get(saved.id);
    const artifact = readFileSync(path.join(fixture.root, saved.artifactRef), 'utf8');
    const persistedRow = JSON.stringify(row);
    for (const persisted of [persistedRow, artifact]) {
      assert.equal(persisted.includes('nested-secret-value-123'), false);
      assert.equal(persisted.includes('nested-api-key-456'), false);
    }
    assert.match(artifact, /REDACTED/);
    assert.match(artifact, /ordinary metadata/);
  } finally {
    fixture.close();
  }
});

test('legacy observation reads recursively redact inline rows and full-size artifacts', () => {
  const fixture = makeFixture();
  try {
    const inlineRaw = JSON.stringify({
      data: { metadata: { apiKey: 'legacy-observation-api-secret-123' } },
      summary: 'ordinary',
    });
    fixture.project.db.prepare(`
      INSERT INTO agent_tool_observations
        (id, project_id, agent_run_id, tool_call_id, tool, status, summary,
         content_json, content_hash, content_bytes, truncated, taint, created_at)
      VALUES ('legacy-inline', ?, 'legacy-run', 'legacy-call-inline', 'file.read',
              'succeeded', 'token=legacy-summary-secret-456', ?, 'old-hash', ?, 0,
              'credential=legacy-taint-secret-789', ?)
    `).run(fixture.project.projectId, inlineRaw, Buffer.byteLength(inlineRaw), Date.now());

    const artifactRaw = JSON.stringify({
      data: { metadata: { privateKey: 'legacy-artifact-private-secret-abc' } },
      summary: 'large legacy observation',
    });
    const artifactRef = '.startnight/agent-observations/legacy-project/legacy-artifact.json';
    const artifactPath = path.join(fixture.root, artifactRef);
    mkdirSync(path.dirname(artifactPath), { recursive: true });
    writeFileSync(artifactPath, artifactRaw, 'utf8');
    fixture.project.db.prepare(`
      INSERT INTO agent_tool_observations
        (id, project_id, agent_run_id, tool_call_id, tool, status, summary,
         content_json, content_hash, content_bytes, truncated, artifact_ref, created_at)
      VALUES ('legacy-artifact', ?, 'legacy-run', 'legacy-call-artifact', 'file.read',
              'succeeded', 'large result', 'old preview', 'old-artifact-hash', ?, 1, ?, ?)
    `).run(fixture.project.projectId, Buffer.byteLength(artifactRaw), artifactRef, Date.now());

    const inline = fixture.recorder.get('legacy-inline');
    const artifact = fixture.recorder.get('legacy-artifact');
    const listed = fixture.recorder.listForRun('legacy-run');
    const artifactContent = readFileSync(artifactPath, 'utf8');
    for (const value of [JSON.stringify(inline), JSON.stringify(listed), artifactContent]) {
      for (const secret of [
        'legacy-observation-api-secret-123',
        'legacy-summary-secret-456',
        'legacy-taint-secret-789',
        'legacy-artifact-private-secret-abc',
      ]) assert.equal(value.includes(secret), false);
    }
    assert.equal(JSON.parse(inline.content_json).data.metadata.apiKey, '[REDACTED]');
    assert.equal(JSON.parse(artifactContent).data.metadata.privateKey, '[REDACTED]');
    assert.equal(artifact.content_hash, createHash('sha256').update(artifactContent, 'utf8').digest('hex'));
  } finally {
    fixture.close();
  }
});

test('observation is idempotent per tool call', () => {
  const fixture = makeFixture();
  try {
    const first = fixture.recorder.record({
      agentRunId: 'run-1',
      toolCallId: 'call-1',
      tool: 'file.read',
      status: 'succeeded',
      result: resultFor('call-1', 'hello'),
    });
    const second = fixture.recorder.record({
      agentRunId: 'run-1',
      toolCallId: 'call-1',
      tool: 'file.read',
      status: 'succeeded',
      result: resultFor('call-1', 'hello again'),
    });
    assert.equal(second.id, first.id);
    assert.equal(fixture.recorder.listForRun('run-1').length, 1);
  } finally {
    fixture.close();
  }
});

test('observation returns the existing row when a concurrent insert wins', () => {
  const fixture = makeFixture();
  try {
    let raced = false;
    const recorder = createObservationRecorder({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      root: fixture.root,
      idFactory: () => {
        if (!raced) {
          raced = true;
          fixture.project.db.prepare(`
            INSERT INTO agent_tool_observations
              (id, project_id, agent_run_id, tool_call_id, tool, status,
               content_json, content_hash, content_bytes, truncated, created_at)
            VALUES ('race-winner', ?, 'run-1', 'call-race', 'file.read',
                    'succeeded', '{}', 'hash', 2, 0, ?)
          `).run(fixture.project.projectId, Date.now());
        }
        return 'race-loser';
      },
    });
    const saved = recorder.record({
      agentRunId: 'run-1',
      toolCallId: 'call-race',
      tool: 'file.read',
      status: 'succeeded',
      result: resultFor('call-race', 'hello'),
    });
    assert.equal(saved.id, 'race-winner');
    assert.equal(recorder.listForRun('run-1').length, 1);
  } finally {
    fixture.close();
  }
});

test('observation queries are project-scoped', () => {
  const fixture = makeFixture();
  try {
    fixture.recorder.record({
      agentRunId: 'run-1',
      toolCallId: 'call-1',
      tool: 'file.read',
      status: 'succeeded',
      result: resultFor('call-1', 'hello'),
    });
    const other = createObservationRecorder({
      db: fixture.project.db,
      projectId: 'other-project',
      root: fixture.root,
    });
    assert.deepEqual(other.listForRun('run-1'), []);
  } finally {
    fixture.close();
  }
});

test('tool loop reports each executed result to the observation recorder', async () => {
  const fixture = makeFixture();
  try {
    const { runtime } = createReadOnlyToolRuntime({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      root: fixture.root,
    });
    const agent = new AgentRuntime({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      toolRuntime: runtime,
      observationRecorder: fixture.recorder,
    });
    const provider = new MockToolProvider({
      script: [
        { toolCalls: [{ callId: 'call_1', name: 'file.read', arguments: { path: 'docs/a.md' } }] },
        { text: 'done' },
      ],
    });
    const result = await agent.run({
      question: 'read docs/a.md',
      provider,
      useTools: true,
      toolBudget: { maxSteps: 4, maxToolCalls: 4 },
    });
    assert.equal(result.status, 'succeeded');
    const rows = fixture.recorder.listForRun(result.agentRunId);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].tool, 'file.read');
    assert.equal(rows[0].status, 'succeeded');
  } finally {
    fixture.close();
  }
});

test('failed tool results are observed', () => {
  const fixture = makeFixture();
  try {
    const recorder = createObservationRecorder({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      root: fixture.root,
    });
    const saved = recorder.record({
      agentRunId: 'run-1',
      toolCallId: 'call-failed',
      tool: 'document.verify_edit',
      status: 'failed',
      result: {
        type: 'tool_result',
        callId: 'call-failed',
        tool: 'document.verify_edit',
        status: 'failed',
        summary: '业务验证未通过',
        error: { code: 'RESULT_VERIFICATION_FAILED', message: 'failed', retryable: false },
        verification: { business: 'verification_failed', checks: [{ name: 'hash', ok: false }] },
        execution: { state: 'confirmed_failed', outcome: 'confirmed_failure' },
      },
    });
    const row = recorder.get(saved.id);
    assert.equal(row.status, 'failed');
    assert.match(row.content_json, /RESULT_VERIFICATION_FAILED/);
  } finally {
    fixture.close();
  }
});
