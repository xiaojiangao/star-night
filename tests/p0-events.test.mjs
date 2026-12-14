import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { AgentRuntime } from '../src/core/agent-runtime.js';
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
