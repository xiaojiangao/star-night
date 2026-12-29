import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';

import { PROJECT_TOOL_DEFINITIONS } from '../src/core/tool-catalog-project.js';
import { runProjectCommand } from '../src/core/project-command-runner.js';
import { createToolRegistry } from '../src/core/tool-registry.js';
import { ToolRuntime, toolArgsHash } from '../src/core/tool-runtime.js';
import { summarizeProjectCommand, summarizeFileCreate, summarizeFileUpdate } from '../src/core/document-tool-runtime.js';
import { updateProjectFileOnDisk, updateProjectFilesOnDisk } from '../src/core/project-file-update.js';
import { createHash } from 'node:crypto';
import { writeFile, readFile, symlink, mkdir } from 'node:fs/promises';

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
  registry.register(PROJECT_TOOL_DEFINITIONS['project.file_update'], {
    handler: async (args) => ({ content: { success: true, ...await updateProjectFileOnDisk(args, { workspaceRoot: root }) } }),
  });
  return new ToolRuntime({
    db: {}, projectId, root, registry,
    gateway: { beginCall: () => 'audit-call', finishCall: () => true },
    approvalGate: ({ args }) => ({ kind: 'exec', commandHash: toolArgsHash(args) }),
    allowedTools: ['project.command', 'project.file_update'], allowWrite: true,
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


test('project.files_update preflights and updates multiple files as one batch', async () => {
  const root = await makeProject();
  const first = 'export const first = 1;\n';
  const second = 'export const second = 2;\n';
  await writeFile(path.join(root, 'first.mjs'), first);
  await writeFile(path.join(root, 'second.mjs'), second);
  const result = await updateProjectFilesOnDisk({
    files: [
      { path: 'first.mjs', content: 'export const first = 10;\n', expectedContentHash: createHash('sha256').update(first).digest('hex') },
      { path: 'second.mjs', content: 'export const second = 20;\n', expectedContentHash: createHash('sha256').update(second).digest('hex') },
    ],
  }, { workspaceRoot: root });
  assert.equal(result.success, true);
  assert.equal(result.count, 2);
  assert.equal(await readFile(path.join(root, 'first.mjs'), 'utf8'), 'export const first = 10;\n');
  assert.equal(await readFile(path.join(root, 'second.mjs'), 'utf8'), 'export const second = 20;\n');
});

test('project.files_update rolls back earlier files when a later batch step is canceled', async () => {
  const root = await makeProject();
  const first = 'export const first = 1;\n';
  const second = 'export const second = 2;\n';
  await writeFile(path.join(root, 'first.mjs'), first);
  await writeFile(path.join(root, 'second.mjs'), second);
  let signalReads = 0;
  const signal = { get aborted() { signalReads += 1; return signalReads >= 4; } };
  await assert.rejects(updateProjectFilesOnDisk({
    files: [
      { path: 'first.mjs', content: 'export const first = 10;\n', expectedContentHash: createHash('sha256').update(first).digest('hex') },
      { path: 'second.mjs', content: 'export const second = 20;\n', expectedContentHash: createHash('sha256').update(second).digest('hex') },
    ],
  }, { workspaceRoot: root, signal }), (error) => error.code === 'TOOL_CANCELLED');
  assert.equal(await readFile(path.join(root, 'first.mjs'), 'utf8'), first);
  assert.equal(await readFile(path.join(root, 'second.mjs'), 'utf8'), second);
});

test('project.files_update rejects a stale member before changing any file', async () => {
  const root = await makeProject();
  const first = 'export const first = 1;';
  const second = 'export const second = 2;';
  await writeFile(path.join(root, 'first.mjs'), first);
  await writeFile(path.join(root, 'second.mjs'), second);
  await assert.rejects(updateProjectFilesOnDisk({
    files: [
      { path: 'first.mjs', content: 'export const first = 10;', expectedContentHash: createHash('sha256').update(first).digest('hex') },
      { path: 'second.mjs', content: 'export const second = 20;', expectedContentHash: '0'.repeat(64) },
    ],
  }, { workspaceRoot: root }), (error) => error.code === 'FILE_CHANGED');
  assert.equal(await readFile(path.join(root, 'first.mjs'), 'utf8'), first);
  assert.equal(await readFile(path.join(root, 'second.mjs'), 'utf8'), second);
});

test('project.file_create approval preview redacts credential-like source content', () => {
  const summary = summarizeFileCreate({
    path: 'config.mjs',
    content: 'export const api_key = "do-not-display-this-secret";\\n',
  });
  assert.doesNotMatch(summary, /do-not-display-this-secret/);
  assert.match(summary, /REDACTED/);
});

test('project edit approval preview rejects stale hashes and sensitive paths', async () => {
  const root = await makeProject();
  const original = 'export const safe = true;\n';
  await writeFile(path.join(root, 'module.mjs'), original);
  await assert.rejects(summarizeFileUpdate({
    path: 'module.mjs',
    content: 'export const safe = false;\n',
    expectedContentHash: '0'.repeat(64),
  }, root), (error) => error.code === 'FILE_CHANGED');
  await assert.rejects(summarizeFileUpdate({
    path: '.env',
    content: 'SECRET=value\n',
    expectedContentHash: '0'.repeat(64),
  }, root), (error) => error.code === 'SENSITIVE_PATH');
  assert.throws(() => summarizeFileCreate({
    path: '.env',
    content: 'SECRET=value\n',
  }), (error) => error.code === 'SENSITIVE_PATH');
});

test('project.file_create refuses content that cannot be fully reviewed', () => {
  assert.throws(() => summarizeFileCreate({
    path: 'large.mjs',
    content: 'x'.repeat(17 * 1024),
  }), (error) => error.code === 'APPROVAL_PREVIEW_TOO_LARGE');
});

test('project.file_update approval preview shows bounded before/after content', async () => {
  const root = await makeProject();
  const original = 'export const mode = "old";\n';
  await writeFile(path.join(root, 'module.mjs'), original);
  const summary = await summarizeFileUpdate({
    path: 'module.mjs',
    content: 'export const mode = "new";\n',
    expectedContentHash: createHash('sha256').update(original).digest('hex'),
  }, root);
  assert.ok(summary.includes('--- a/module.mjs'));
  assert.ok(summary.includes('-export const mode = "old"'));
  assert.ok(summary.includes('+export const mode = "new"'));
});

test('project.file_update rejects a truncated diff preview for very large line-heavy files', async () => {
  const root = await makeProject();
  const original = 'old line\n'.repeat(70000);
  await writeFile(path.join(root, 'module.mjs'), original);
  await assert.rejects(summarizeFileUpdate({
    path: 'module.mjs',
    content: 'new line\n'.repeat(70000),
    expectedContentHash: createHash('sha256').update(original).digest('hex'),
  }, root), (error) => error.code === 'APPROVAL_PREVIEW_TRUNCATED');
});

test('project.file_update replaces an existing source file only when its read hash is current', async () => {
  const root = await makeProject();
  const sourcePath = path.join(root, 'src', 'main.mjs');
  await mkdir(path.dirname(sourcePath), { recursive: true });
  const original = 'export const answer = 41;\\n';
  await writeFile(sourcePath, original, 'utf8');
  const expectedContentHash = createHash('sha256').update(original, 'utf8').digest('hex');
  const updated = await updateProjectFileOnDisk({
    path: 'src/main.mjs',
    content: 'export const answer = 42;\\n',
    expectedContentHash,
  }, { workspaceRoot: root });
  assert.equal(updated.changed, true);
  assert.equal(updated.previousContentHash, expectedContentHash);
  assert.equal(await readFile(sourcePath, 'utf8'), 'export const answer = 42;\\n');
  await assert.rejects(updateProjectFileOnDisk({
    path: 'src/main.mjs',
    content: 'stale overwrite',
    expectedContentHash,
  }, { workspaceRoot: root }), (error) => error.code === 'FILE_CHANGED');
  assert.equal(await readFile(sourcePath, 'utf8'), 'export const answer = 42;\\n');
});

test('project.file_update rejects sensitive paths, missing hashes, and symlinks', async () => {
  const root = await makeProject();
  await writeFile(path.join(root, '.env'), 'SECRET=value', 'utf8');
  await writeFile(path.join(root, 'source.mjs'), 'safe', 'utf8');
  await symlink(path.join(root, 'source.mjs'), path.join(root, 'linked.mjs'));
  const hash = createHash('sha256').update('safe').digest('hex');
  await assert.rejects(updateProjectFileOnDisk({
    path: '.env', content: 'changed', expectedContentHash: hash,
  }, { workspaceRoot: root }), (error) => error.code === 'SENSITIVE_PATH');
  await assert.rejects(updateProjectFileOnDisk({
    path: 'source.mjs', content: 'changed',
  }, { workspaceRoot: root }), (error) => error.code === 'EXPECTED_HASH_REQUIRED');
  await assert.rejects(updateProjectFileOnDisk({
    path: 'linked.mjs', content: 'changed', expectedContentHash: hash,
  }, { workspaceRoot: root }));
});

test('project.file_update executes through ToolRuntime only with user initiation or approval', async () => {
  const root = await makeProject();
  const sourcePath = path.join(root, 'main.mjs');
  const original = 'export const value = 1;\\n';
  await writeFile(sourcePath, original, 'utf8');
  const expectedContentHash = createHash('sha256').update(original, 'utf8').digest('hex');
  const runtime = createRuntime(root, 'project-update-1');
  const modelResult = await runtime.execute('project.file_update', {
    path: 'main.mjs', content: 'export const value = 2;\\n', expectedContentHash,
  }, { callId: 'model-update-1' });
  assert.equal(modelResult.status, 'awaiting_approval');
  const userContext = runtime.createContext({ userInitiated: true, agentRole: 'operator' });
  const userResult = await runtime.execute('project.file_update', {
    path: 'main.mjs', content: 'export const value = 2;\\n', expectedContentHash,
  }, { context: userContext });
  assert.equal(userResult.status, 'succeeded');
  assert.equal(userResult.data.content.changed, true);
  assert.equal(await readFile(sourcePath, 'utf8'), 'export const value = 2;\\n');
});
