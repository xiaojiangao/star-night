import test from 'node:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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
