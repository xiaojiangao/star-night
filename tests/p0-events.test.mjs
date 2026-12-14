import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { AgentRuntime } from '../src/core/agent-runtime.js';
import { AgentToolService } from '../src/core/agent-tool-service.js';
import { createAgentRunWaitService } from '../src/core/agent-run-wait-service.js';
import { closeProject, openProject } from '../src/core/db.js';
import { MockToolProvider } from '../src/core/provider.js';
import { createReadOnlyToolRuntime } from '../src/core/tool-runtime.js';

function makeProject() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-p0-events-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'a.md'), '# A\n');
  const project = openProject(root);
  return {
    root,
    project,
    close() {
      closeProject(project);
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test('resumed settle reports the legacy final status, not the verification status', () => {
  const fixture = makeProject();
  try {
    fixture.project.db.prepare(`
      INSERT INTO agent_runs (id, project_id, root_agent, status, created_at)
      VALUES ('run-1', ?, 'query', 'running', ?)
    `).run(fixture.project.projectId, Date.now());
    const waitService = createAgentRunWaitService({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
    });
    const service = new AgentToolService({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      root: fixture.root,
      processInstanceId: 'process-1',
      services: {
        toolRuntime: {},
        waitService,
        executionService: {},
        messageBus: { publish() {} },
      },
    });
    const settled = service._settleResumedRun('run-1', {
      status: 'succeeded',
      result: { status: 'succeeded', tool: 'document.save' },
    });
    assert.equal(settled.finalStatus, 'done');
    assert.notEqual(settled.work.status, 'done');
    const row = fixture.project.db.prepare(
      'SELECT status, outcome FROM agent_runs WHERE id = ?',
    ).get('run-1');
    assert.equal(row.status, 'done');
    assert.equal(row.outcome, settled.work.outcome);
  } finally {
    fixture.close();
  }
});

test('tool path publishes ids-only lifecycle events', async () => {
  const fixture = makeProject();
  try {
    const events = [];
    const bus = {
      publish(type, payload) {
        events.push({ type, payload });
      },
    };
    const { runtime } = createReadOnlyToolRuntime({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      root: fixture.root,
    });
    const agent = new AgentRuntime({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      toolRuntime: runtime,
      messageBus: bus,
    });
    const provider = new MockToolProvider({
      script: [
        { toolCalls: [{ callId: 'call_1', name: 'file.read', arguments: { path: 'docs/a.md' } }] },
        { text: 'done' },
      ],
    });
    await agent.run({
      question: 'read docs/a.md',
      provider,
      useTools: true,
      toolBudget: { maxSteps: 4, maxToolCalls: 4 },
    });

    assert.deepEqual(
      events.map((event) => event.type),
      ['agent.run.started', 'tool.call.finished', 'agent.run.finished'],
    );
    for (const event of events) {
      assert.equal('question' in event.payload, false);
      assert.equal('answer' in event.payload, false);
    }
    const toolEvent = events.find((event) => event.type === 'tool.call.finished');
    assert.equal(toolEvent.payload.tool, 'file.read');
    assert.equal(toolEvent.payload.status, 'succeeded');
    assert.ok(toolEvent.payload.toolCallId);
  } finally {
    fixture.close();
  }
});
