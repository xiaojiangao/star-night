import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { createProjectExecutionServicesRegistry } from '../src/core/project-execution-services.js';
import { makePptx } from './helpers/pptx-fixture.mjs';

test('production EEP reads PPTX slides through the built-in parser and ToolRuntime', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'starnight-pptx-runtime-'));
  writeFileSync(path.join(root, 'briefing.pptx'), makePptx({
    slides: [
      { title: 'Quarterly Results', body: 'Revenue increased to 42.', notes: 'Confirm the revenue source.' },
      { title: 'Next Steps', body: 'Validate the next quarter forecast.' },
    ],
  }));
  const project = openProject(root);
  const servicesRegistry = createProjectExecutionServicesRegistry({ processInstanceId: 'pptx-integration-test' });
  try {
    const services = servicesRegistry.get(root, project);
    assert.ok(services.capabilityRuntime.listCapabilityIds().includes('tool:ppt.read_slides'));
    assert.equal(services.capabilityRuntime.resolveCapabilityForAbstractId('ppt.read_slides')?.toolName, 'ppt.read_slides');
    const execution = await services.capabilityRuntime.executePlan({
      plan: {
        schemaVersion: 1, planId: 'pptx-eep-test', projectId: project.projectId, executionAuthorized: false,
        steps: [{
          id: 'read-briefing', capabilityId: 'tool:ppt.read_slides', toolName: 'ppt.read_slides',
          dependsOn: [], approval: { required: false }, modelPolicy: 'none',
        }],
      },
      taskContext: {
        projectId: project.projectId,
        question: 'Read briefing.pptx and summarize the presentation.',
        capabilityInputs: { 'tool:ppt.read_slides': { path: 'briefing.pptx', maxSlides: 10, maxChars: 4000 } },
      },
      toolContext: services.toolRuntime.createContext({ runId: 'pptx-eep-test', traceId: 'pptx-eep-test' }),
    });
    assert.equal(execution.status, 'succeeded', JSON.stringify(execution));
    const step = execution.steps[0];
    assert.equal(step.status, 'verified');
    const content = step.toolResult.data.content;
    assert.equal(content.path, 'briefing.pptx');
    assert.equal(content.slides.length, 2);
    assert.ok(content.slides[0].text.includes('Quarterly Results'));
    assert.ok(content.slides[0].text.includes('Revenue increased to 42.'));
    assert.ok(content.slides[0].notes.some((note) => note.includes('Confirm the revenue source.')));
    assert.match(content.contentHash, /^sha256:[a-f0-9]{64}$/);
    assert.equal(step.verificationEvidence?.source, 'ppt.read_slides');

    const escaped = await services.toolRuntime.execute('ppt.read_slides', { path: '../outside.pptx' }, {
      context: services.toolRuntime.createContext({ runId: 'pptx-path-escape' }),
    });
    assert.equal(escaped.status, 'denied');
  } finally {
    servicesRegistry.closeAll();
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
