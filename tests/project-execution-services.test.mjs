import test from 'node:test';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MockToolProvider } from '../src/core/provider.js';

import { closeProject, openProject } from '../src/core/db.js';
import { createProjectExecutionServicesRegistry } from '../src/core/project-execution-services.js';

test('production document runtime injects dependencies for registered workspace search tools', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'starnight-execution-services-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'fixture', scripts: { build: 'node build.mjs', test: 'node --test' } }));
  writeFileSync(path.join(root, 'docs', 'needle.md'), '# needle\nsearchable runtime evidence\n');
  const project = openProject(root);
  const registry = createProjectExecutionServicesRegistry({
    processInstanceId: 'test-process',
  });
  try {
    const services = registry.get(root, project);
    assert.ok(services.experienceWorkPlanEngine);
    assert.ok(services.workPlanRuntime);
    assert.ok(services.capabilityRuntime);
    const inspection = await services.toolRuntime.execute('project.inspect', {}, { context: services.toolRuntime.createContext() });
    assert.equal(inspection.status, 'succeeded');
    assert.equal(inspection.data.content.executed, false);
    assert.ok(inspection.data.content.projectTypes.includes('node'));
    assert.ok(inspection.data.content.suggestedCommands.some((item) => item.label === 'test' && item.command === 'npm'));
    assert.deepEqual(
      services.capabilityRuntime.listCapabilityIds(),
      [
        'tool:csv.read',
        'tool:doc.read_sections',
        'tool:document.open',
        'tool:document.propose_edit',
        'tool:file.read',
        'tool:file.search',
        'tool:file.stat',
        'tool:knowledge.search',
        'tool:ppt.read_slides',
        'tool:project.inspect',
        'tool:project.status',
        'tool:table.read_range',
        'tool:workspace.list',
      ],
    );

    const source = path.join(root, 'docs', 'editable.mjs');
    const secondSource = path.join(root, 'docs', 'second.mjs');
    const original = 'export const flag = false;\n';
    const secondOriginal = 'export const second = false;\n';
    writeFileSync(source, original);
    writeFileSync(secondSource, secondOriginal);
    const expectedContentHash = createHash('sha256').update(original, 'utf8').digest('hex');
    const secondExpectedHash = createHash('sha256').update(secondOriginal, 'utf8').digest('hex');
    const updateContext = services.toolRuntime.createContext({
      agentRole: 'operator',
      userInitiated: true,
    });
    const updated = await services.toolRuntime.execute('project.files_update', {
      files: [
        { path: 'docs/editable.mjs', content: 'export const flag = true;\n', expectedContentHash },
        { path: 'docs/second.mjs', content: 'export const second = true;\n', expectedContentHash: secondExpectedHash },
      ],
    }, { context: updateContext });
    assert.equal(updated.status, 'succeeded', JSON.stringify(updated.error ?? updated));
    assert.equal(updated.data?.content?.success, true);
    assert.equal(updated.data?.content?.count, 2);
    assert.equal(readFileSync(source, 'utf8'), 'export const flag = true;\n');
    assert.equal(readFileSync(secondSource, 'utf8'), 'export const second = true;\n');
    for (const sourcePath of ['docs/editable.mjs', 'docs/second.mjs']) {
      const checked = await services.toolRuntime.execute('project.command', {
        command: process.execPath,
        args: ['--check', sourcePath],
        cwd: '.',
      }, { context: updateContext });
      assert.equal(checked.status, 'succeeded', JSON.stringify(checked.data?.content ?? checked.error ?? checked));
      assert.equal(checked.data?.content?.success, true);
      assert.equal(checked.data?.content?.exitCode, 0);
    }

    const context = services.toolRuntime.createContext({
      runId: 'search-run',
      traceId: 'search-trace',
    });
    const result = await services.toolRuntime.execute(
      'file.search',
      { query: 'searchable', kind: 'content', maxResults: 10 },
      { context },
    );
    assert.equal(result.status, 'succeeded', JSON.stringify(result.error ?? result));
    assert.ok(result.data?.content?.hits?.some((hit) => hit.path === 'docs/needle.md'));
  } finally {
    registry.closeAll();
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});


test('Agent file updates surface an exec Wait preview and apply only after host approval', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'starnight-agent-project-flow-'));
  mkdirSync(path.join(root, 'src'), { recursive: true });
  const file = path.join(root, 'src', 'agent.mjs');
  const original = 'export const agentValue = 1;\n';
  writeFileSync(file, original);
  const project = openProject(root);
  const registry = createProjectExecutionServicesRegistry({ processInstanceId: 'agent-project-flow' });
  try {
    const services = registry.get(root, project);
    const provider = new MockToolProvider({
      script: [
        {
          toolCalls: [{
            callId: 'read-agent-file',
            name: 'file.read',
            arguments: { path: 'src/agent.mjs' },
          }],
        },
        ({ messages }) => {
          const toolTurn = [...messages].reverse().find((message) => message.role === 'tool');
          const read = toolTurn?.results?.[0]?.data?.content;
          assert.equal(typeof read?.contentHash, 'string');
          return {
            toolCalls: [{
              callId: 'update-agent-file',
              name: 'project.files_update',
              arguments: {
                files: [{
                  path: 'src/agent.mjs',
                  content: 'export const agentValue = 2;\n',
                  expectedContentHash: read.contentHash,
                }],
              },
            }],
          };
        },
      ],
    });
    const started = services.agentToolService.startRun({
      requestId: 'agent-project-flow-start',
      question: '把 src/agent.mjs 中的 agentValue 改成 2。',
      role: 'developer',
      identity: 'local-user',
      deviceId: null,
      provider,
      model: 'mock',
      toolBudget: { maxSteps: 5, maxToolCalls: 5 },
    });
    let run = null;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      run = services.agentToolService.getRun({ runId: started.runId });
      if (run.status !== 'queued' && run.status !== 'running') break;
    }
    const toolCalls = run?.agentRunId ? project.db.prepare('SELECT tool, status, error FROM tool_calls WHERE run_id = ? ORDER BY created_at').all(run.agentRunId) : [];
    assert.equal(run?.status, 'waiting_approval', JSON.stringify({ execution: run?.execution, toolCalls }));
    assert.equal(run.wait?.approvalKind, 'exec');
    assert.ok((run.wait?.commandSummary || '').includes('--- a/src/agent.mjs'));
    assert.ok((run.wait?.commandSummary || '').includes('-export const agentValue = 1;'));
    assert.ok((run.wait?.commandSummary || '').includes('+export const agentValue = 2;'));
    assert.equal(readFileSync(file, 'utf8'), original);

    const approved = await services.agentToolService.approve({
      requestId: 'agent-project-flow-approve',
      waitId: run.wait.waitId,
      runId: started.runId,
    });
    assert.equal(approved.toolResult?.success, true);
    assert.equal(approved.toolResult?.count, 1);
    assert.equal(readFileSync(file, 'utf8'), 'export const agentValue = 2;\n');
  } finally {
    registry.closeAll();
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});


test('host can cancel an approved long-running project command', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'starnight-agent-command-cancel-'));
  const project = openProject(root);
  const registry = createProjectExecutionServicesRegistry({ processInstanceId: 'agent-command-cancel' });
  const marker = path.join(root, 'cancel-marker.txt');
  try {
    const services = registry.get(root, project);
    const provider = new MockToolProvider({
      script: [{
        toolCalls: [{
          callId: 'start-long-command',
          name: 'project.command',
          arguments: {
            command: process.execPath,
            args: ['-e', "setTimeout(() => require('node:fs').writeFileSync('cancel-marker.txt', 'done'), 2500)"],
            cwd: '.',
          },
        }],
      }],
    });
    const started = services.agentToolService.startRun({
      requestId: 'agent-command-cancel-start',
      question: '运行一个可被取消的长时间命令。',
      role: 'developer',
      provider,
      model: 'mock',
      toolBudget: { maxSteps: 3, maxToolCalls: 3 },
    });
    let run = null;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      run = services.agentToolService.getRun({ runId: started.runId });
      if (run.status !== 'queued' && run.status !== 'running') break;
    }
    assert.equal(run?.status, 'waiting_approval');
    assert.equal(run.wait?.approvalKind, 'exec');

    let approvalFailureStack = null;
    const originalApproveInternal = services.agentToolService._approveInternal.bind(services.agentToolService);
    services.agentToolService._approveInternal = async (...args) => {
      try { return await originalApproveInternal(...args); }
      catch (error) { approvalFailureStack = error?.stack ?? String(error); throw error; }
    };
    const approvalPromise = services.agentToolService.approve({
      requestId: 'agent-command-cancel-approve',
      waitId: run.wait.waitId,
      runId: started.runId,
      identity: 'local-user',
      deviceId: null,
    }).then((value) => ({ value }), (error) => ({ error: { code: error?.code, message: error?.message } }));
    let controllerReady = false;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (services.agentToolService.approvalControllers?.has(started.runId)) {
        controllerReady = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    if (!controllerReady) {
      const outcome = await approvalPromise;
      const current = services.agentToolService.getRun({ runId: started.runId });
      assert.fail(JSON.stringify({ controllerReady, outcome, current, approvalFailureStack }));
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
    const cancellation = services.agentToolService.cancelRun({ runId: started.runId, identity: 'local-user', deviceId: null });
    assert.equal(cancellation.canceled, true);
    const approvalOutcome = await approvalPromise;
    assert.ok(approvalOutcome.value, JSON.stringify({ approvalOutcome, approvalFailureStack }));
    const approved = approvalOutcome.value;
    assert.equal(approved.status, 'canceled');
    assert.equal(approved.toolStatus, 'cancelled');
    await new Promise((resolve) => setTimeout(resolve, 2700));
    assert.equal(existsSync(marker), false, 'the child command must not finish after cancellation');
  } finally {
    registry.closeAll();
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
