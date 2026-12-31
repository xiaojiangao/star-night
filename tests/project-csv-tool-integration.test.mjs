import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { createProjectExecutionServicesRegistry } from '../src/core/project-execution-services.js';

test('production EEP reads CSV through CapabilityRuntime and ToolRuntime with project evidence', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'starnight-csv-runtime-'));
  writeFileSync(path.join(root, 'metrics.csv'), 'name,value\nalpha,12\nbeta,18\n');
  const project = openProject(root);
  const servicesRegistry = createProjectExecutionServicesRegistry({ processInstanceId: 'csv-integration-test' });
  try {
    const services = servicesRegistry.get(root, project);
    assert.ok(services.capabilityRuntime.listCapabilityIds().includes('tool:csv.read'));
    assert.equal(services.capabilityRuntime.resolveCapabilityForAbstractId('csv.read')?.toolName, 'csv.read');
    const taskContext = {
      projectId: project.projectId,
      question: 'Read metrics.csv and report its rows.',
      capabilityInputs: { 'tool:csv.read': { path: 'metrics.csv', maxRows: 20 } },
    };
    const execution = await services.capabilityRuntime.executePlan({
      plan: {
        schemaVersion: 1, planId: 'csv-eep-test', projectId: project.projectId, executionAuthorized: false,
        steps: [{
          id: 'read-metrics', capabilityId: 'tool:csv.read', toolName: 'csv.read',
          dependsOn: [], approval: { required: false }, modelPolicy: 'none',
        }],
      },
      taskContext,
      toolContext: services.toolRuntime.createContext({ runId: 'csv-eep-test', traceId: 'csv-eep-test' }),
    });
    assert.equal(execution.status, 'succeeded', JSON.stringify(execution));
    assert.equal(execution.steps[0].status, 'verified');
    const content = execution.steps[0].toolResult.data.content;
    assert.equal(content.path, 'metrics.csv');
    assert.deepEqual(content.headers, ['name', 'value']);
    assert.deepEqual(content.rows, [['alpha', '12'], ['beta', '18']]);
    assert.equal(content.totalRows, 2);
    assert.match(content.contentHash, /^sha256:[a-f0-9]{64}$/);
    assert.equal(execution.steps[0].verificationEvidence?.source, 'csv.read');
    assert.equal(execution.steps[0].verificationEvidence?.callId, execution.steps[0].toolResult.callId);
    assert.equal(typeof execution.steps[0].toolResult.callId, 'string');
    assert.ok(execution.steps[0].toolResult.callId.length > 0);

    const escaped = await services.toolRuntime.execute('csv.read', { path: '../outside.csv' }, {
      context: services.toolRuntime.createContext({ runId: 'csv-path-escape' }),
    });
    assert.equal(escaped.status, 'denied');
    const taskDenied = await services.toolRuntime.execute('csv.read', { path: 'metrics.csv' }, {
      context: services.toolRuntime.createContext({ runId: 'csv-task-denied', deniedPaths: ['metrics.csv'] }),
    });
    assert.equal(taskDenied.status, 'denied');
  } finally {
    servicesRegistry.closeAll();
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
