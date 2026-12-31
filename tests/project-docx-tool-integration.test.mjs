import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { createProjectExecutionServicesRegistry } from '../src/core/project-execution-services.js';
import { makeDocx, paragraph, table } from './helpers/docx-fixture.mjs';

test('production EEP reads DOCX sections through the built-in parser and ToolRuntime', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'starnight-docx-runtime-'));
  const document = makeDocx(
    paragraph('Quarterly Report', { style: 'Heading1' })
      + paragraph('Revenue increased to 42.')
      + table([['Metric', 'Value'], ['Revenue', '42']]),
  );
  writeFileSync(path.join(root, 'report.docx'), document);
  const project = openProject(root);
  const servicesRegistry = createProjectExecutionServicesRegistry({ processInstanceId: 'docx-integration-test' });
  try {
    const services = servicesRegistry.get(root, project);
    assert.ok(services.capabilityRuntime.listCapabilityIds().includes('tool:doc.read_sections'));
    assert.equal(services.capabilityRuntime.resolveCapabilityForAbstractId('doc.read_sections')?.toolName, 'doc.read_sections');
    const execution = await services.capabilityRuntime.executePlan({
      plan: {
        schemaVersion: 1, planId: 'docx-eep-test', projectId: project.projectId, executionAuthorized: false,
        steps: [{
          id: 'read-report', capabilityId: 'tool:doc.read_sections', toolName: 'doc.read_sections',
          dependsOn: [], approval: { required: false }, modelPolicy: 'none',
        }],
      },
      taskContext: {
        projectId: project.projectId,
        question: 'Read report.docx and summarize the quarterly report.',
        capabilityInputs: { 'tool:doc.read_sections': { path: 'report.docx', maxChars: 2000 } },
      },
      toolContext: services.toolRuntime.createContext({ runId: 'docx-eep-test', traceId: 'docx-eep-test' }),
    });
    assert.equal(execution.status, 'succeeded', JSON.stringify(execution));
    const step = execution.steps[0];
    assert.equal(step.status, 'verified');
    const content = step.toolResult.data.content;
    assert.equal(content.path, 'report.docx');
    assert.ok(content.sections.some((section) => section.text.includes('Quarterly Report')));
    assert.ok(content.sections.some((section) => section.text.includes('Revenue increased to 42.')));
    assert.ok(content.sections.some((section) => section.text.includes('Metric | Value')));
    assert.match(content.contentHash, /^sha256:[a-f0-9]{64}$/);
    assert.equal(step.verificationEvidence?.source, 'doc.read_sections');

    const escaped = await services.toolRuntime.execute('doc.read_sections', { path: '../outside.docx' }, {
      context: services.toolRuntime.createContext({ runId: 'docx-path-escape' }),
    });
    assert.equal(escaped.status, 'denied');
  } finally {
    servicesRegistry.closeAll();
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
