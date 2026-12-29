import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';

import { PROJECT_TOOL_DEFINITIONS } from '../src/core/tool-catalog-project.js';
import { runProjectCommand } from '../src/core/project-command-runner.js';
import { createToolRegistry } from '../src/core/tool-registry.js';
import { ToolRuntime, toolArgsHash } from '../src/core/tool-runtime.js';
import { summarizeProjectCommand } from '../src/core/document-tool-runtime.js';

const roots = [];
async function makeProject() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'starnight-project-tool-'));
  roots.push(root);
  return root;
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
function createRuntime(root, projectId) {
  const registry = createToolRegistry();
  registry.register(PROJECT_TOOL_DEFINITIONS['project.command'], {
    handler: async (args, context) => ({ content: await runProjectCommand({ ...args, root, signal: context.signal }) }),
  });
  return new ToolRuntime({
    db: {}, projectId, root, registry,
    gateway: { beginCall: () => 'audit-call', finishCall: () => true },
    approvalGate: ({ args }) => ({ kind: 'exec', commandHash: toolArgsHash(args) }),
    allowedTools: ['project.command'], allowWrite: true,
    contextDefaults: { capabilities: ['project.execute'], scopes: [{ type: 'project', id: projectId }] },
  });
}
test('project.command cannot execute from an Agent/model context', async () => {
  const root = await makeProject();
  const result = await createRuntime(root, 'project-1').execute('project.command', {
    command: process.execPath, args: ['-e', 'process.stdout.write("should-not-run")'],
  }, { callId: 'model-call-1' });
  assert.equal(result.status, 'awaiting_approval');
  assert.equal(result.approval.kind, 'exec');
});
test('user-confirmed project.command executes through ToolRuntime and returns process evidence', async () => {
  const root = await makeProject();
  const runtime = createRuntime(root, 'project-2');
  const context = runtime.createContext({ userInitiated: true, agentRole: 'operator' });
  const result = await runtime.execute('project.command', {
    command: process.execPath, args: ['-e', 'process.stdout.write("compile-ok")'],
  }, { context });
  assert.equal(result.status, 'succeeded');
  assert.equal(result.data.content.success, true);
  assert.equal(result.data.content.exitCode, 0);
  assert.equal(result.data.content.stdout, 'compile-ok');
  assert.equal(result.verification.business, 'verified');
  assert.equal(result.callId, 'audit-call');
});
test('non-zero build/test exit is returned as process evidence', async () => {
  const root = await makeProject();
  const runtime = createRuntime(root, 'project-3');
  const context = runtime.createContext({ userInitiated: true, agentRole: 'operator' });
  const result = await runtime.execute('project.command', {
    command: process.execPath, args: ['-e', 'process.stderr.write("test failed"); process.exit(4)'],
  }, { context });
  assert.equal(result.status, 'failed');
  assert.equal(result.error.code, 'PROJECT_COMMAND_FAILED');
  assert.equal(result.data.content.success, false);
  assert.equal(result.data.content.exitCode, 4);
  assert.equal(result.data.content.stderr, 'test failed');
});

test('project command approval preview shows arguments while masking common secrets', () => {
  assert.equal(
    summarizeProjectCommand({
      command: 'npm',
      args: ['run', 'build', '--token=do-not-show', '--password', 'private-value'],
      cwd: 'apps/web',
    }),
    'npm run build --token=*** --password *** · cwd=apps/web',
  );
});
