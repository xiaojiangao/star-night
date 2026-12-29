import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { createProjectExecutionServicesRegistry } from '../src/core/project-execution-services.js';
import { makeXlsx } from './helpers/xlsx-fixture.mjs';

test('production EEP reads XLSX through the built-in parser and ToolRuntime', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'starnight-xlsx-runtime-'));
  const workbook = makeXlsx({
    sharedStrings: ['name', 'amount', 'alpha', '12', 'beta', '18'],
    sheets: [{
      name: 'Summary',
      rows: '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>'
        + '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2" t="s"><v>3</v></c></row>'
        + '<row r="3"><c r="A3" t="s"><v>4</v></c><c r="B3" t="s"><v>5</v></c></row>',
    }],
  });
  writeFileSync(path.join(root, 'summary.xlsx'), workbook);
  const project = openProject(root);
  const servicesRegistry = createProjectExecutionServicesRegistry({ processInstanceId: 'xlsx-integration-test' });
  try {
    const services = servicesRegistry.get(root, project);
    assert.ok(services.capabilityRuntime.listCapabilityIds().includes('tool:table.read_range'));
    assert.equal(services.capabilityRuntime.resolveCapabilityForAbstractId('table.read_range')?.toolName, 'table.read_range');
    const execution = await services.capabilityRuntime.executePlan({
      plan: {
        schemaVersion: 1, planId: 'xlsx-eep-test', projectId: project.projectId, executionAuthorized: false,
        steps: [{
          id: 'read-summary', capabilityId: 'tool:table.read_range', toolName: 'table.read_range',
          dependsOn: [], approval: { required: false }, modelPolicy: 'none',
        }],
      },
      taskContext: {
        projectId: project.projectId,
        question: 'Read the Summary worksheet in summary.xlsx.',
        capabilityInputs: { 'tool:table.read_range': { path: 'summary.xlsx', sheet: 'Summary', maxRows: 20 } },
      },
      toolContext: services.toolRuntime.createContext({ runId: 'xlsx-eep-test', traceId: 'xlsx-eep-test' }),
    });
    assert.equal(execution.status, 'succeeded', JSON.stringify(execution));
    const step = execution.steps[0];
    assert.equal(step.status, 'verified');
    assert.equal(step.toolResult.data.content.activeSheet, 'Summary');
    assert.deepEqual(step.toolResult.data.content.headers, ['name', 'amount']);
    assert.deepEqual(step.toolResult.data.content.rows, [['alpha', '12'], ['beta', '18']]);
    assert.match(step.toolResult.data.content.contentHash, /^sha256:[a-f0-9]{64}$/);
    assert.equal(step.verificationEvidence?.source, 'table.read_range');

    const escaped = await services.toolRuntime.execute('table.read_range', { path: '../outside.xlsx' }, {
      context: services.toolRuntime.createContext({ runId: 'xlsx-path-escape' }),
    });
    assert.equal(escaped.status, 'denied');
  } finally {
    servicesRegistry.closeAll();
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
