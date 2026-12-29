import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { createProjectExecutionServicesRegistry } from '../src/core/project-execution-services.js';

test('production document runtime injects dependencies for registered workspace search tools', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'starnight-execution-services-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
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
        'tool:project.status',
        'tool:table.read_range',
        'tool:workspace.list',
      ],
    );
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
